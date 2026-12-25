'use strict';

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, shell, dialog, powerMonitor } = require('electron');

// Disable GPU acceleration to prevent renderer crashes
app.disableHardwareAcceleration();

// ── Internal modules ────────────────────────────────────────────────────────────
const { createTray, hasTray, setPaused: setTrayPaused, updateTooltip, showBalloon, onPauseToggle } = require('./tray');
const {
  startMonitoring,
  stopMonitoring,
  getHistory,
  clearHistory,
  onClipboardChange,
  writeToClipboard,
  configure,
  getImagePath,
  copyHistoryItem,
  trimHistory,
} = require('./clipboard-monitor');
const {
  createServer,
  broadcastClipboard,
  broadcastFileAvailable,
  getConnectedDevices,
  onDeviceConnect,
  onDeviceDisconnect,
  onFileReceived,
  broadcastSettings,
  broadcastRaw,
} = require('./server');
const { generateCertificates, acknowledgeRotation } = require('./certificates');
const {
  getLocalIP,
  getNetworkInterfaces,
  followNetwork,
  getLocalName,
  generateQRCode,
  startMDNS,
  stopMDNS,
} = require('./network');
const { createFileManager } = require('./file-manager');
const { createPolicy, validateSettings } = require('./settings');
const { migrateData, atomicJSON, retireLegacyCertificates } = require('./storage');
const { createDeviceStore } = require('./devices');
const { hashPassword } = require('./pairing-password');

// ── Constants ───────────────────────────────────────────────────────────────────
const LEGACY_DATA_DIR = path.join(__dirname, '..', '..', 'data');
let DATA_DIR;
let CONFIG_PATH;
const DEFAULT_PORT = 8443;
const NETWORK_CHECK_MS = 5000;
const LOCAL_NAME = getLocalName();
const ICON_PATH = path.join(__dirname, '..', '..', 'assets', 'tray-icon.png');

// ── State ───────────────────────────────────────────────────────────────────────
let mainWindow = null;
let config = null;
let serverInfo = { ip: '127.0.0.1', port: DEFAULT_PORT };
let fileManager = null;
let syncPolicy;
let runningServer;
let devices;
let expiryTimer;
let certData;
let networkTimer;
let lastAdapter = null; // adapter last served on; kept while the network is away
let pendingIP = null;   // address seen by one check, acted on when the next one agrees
let relisten = false;   // the network dropped or the PC slept, so the old socket may be dead
let rebinding = false;

// ── Config persistence ──────────────────────────────────────────────────────────

function loadConfig() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    if (fs.existsSync(CONFIG_PATH)) {
      const raw = fs.readFileSync(CONFIG_PATH, 'utf-8');
      const loaded = JSON.parse(raw);
      loaded.port = Number.isInteger(loaded.port) && loaded.port >= 1 && loaded.port <= 65535 ? loaded.port : DEFAULT_PORT;
      loaded.settings = validateSettings(loaded.settings);
      if (!loaded.networkInterface || typeof loaded.networkInterface.name !== 'string' || typeof loaded.networkInterface.address !== 'string') {
        loaded.networkInterface = null;
      }
      return loaded;
    }
  } catch (err) {
    console.error('[Main] Failed to load config:', err.message);
    throw err;
  }

  // First-run defaults
  const defaults = {
    port: DEFAULT_PORT,
    settings: {
      syncText: true,
      syncImages: true,
      syncFiles: true,
      maxHistory: 50,
    },
  };
  saveConfig(defaults);
  return defaults;
}

function saveConfig(cfg) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    atomicJSON(CONFIG_PATH, cfg);
  } catch (err) {
    console.error('[Main] Failed to save config:', err.message);
    throw err;
  }
}

function selectNetwork(preferred) {
  try {
    if (preferred && !getNetworkInterfaces().some((entry) => entry.name === preferred.name && entry.address === preferred.address)) {
      throw new Error('This network address is no longer available. Open the tray menu again to refresh the list.');
    }
    if ((config.networkInterface?.name || null) === (preferred?.name || null)
      && (config.networkInterface?.address || null) === (preferred?.address || null)) return;
    const nextConfig = { ...config, networkInterface: preferred };
    saveConfig(nextConfig);
    config = nextConfig;
    // The normal startup path updates TLS, allowed hosts, status, and the QR code together.
    app.relaunch();
    app.quit();
  } catch (err) {
    dialog.showErrorBox('Network interface could not be changed', err.message);
  }
}

const listenOn = (ip) => ({
  // Listen only on the selected adapter, not on every network the PC is on.
  host: ip,
  hostnames: [ip, '127.0.0.1', 'localhost', LOCAL_NAME].filter(Boolean),
});

/**
 * Phones get this PC's name, so a new address does not end their pairing. VPN and
 * virtual adapters do not carry .local lookups, so there they get the address.
 */
function serverUrl(useIP) {
  const byName = LOCAL_NAME && !useIP && !(lastAdapter?.score < 0);
  return `https://${byName ? LOCAL_NAME : serverInfo.ip}:${serverInfo.port}`;
}

/** Follow the PC's address while running: DHCP changes, sleep, new Wi-Fi, or a late network. */
async function checkNetwork() {
  if (rebinding || app.isQuiting) return;
  const next = followNetwork(config.networkInterface, lastAdapter);
  const ip = next?.address || '127.0.0.1';
  if (ip !== serverInfo.ip) relisten = true;
  if (!relisten && runningServer.httpsServer.listening) return;
  // Two checks must agree, so a flapping adapter does not keep moving the server.
  if (ip !== pendingIP) { pendingIP = ip; return; }
  rebinding = true;
  try {
    // Coming back on the same address needs no new certificate or pairing code.
    // Every certificate also covers 127.0.0.1, so losing the network needs none either.
    const moved = !!next && ip !== lastAdapter?.address;
    if (moved) certData = await generateCertificates(DATA_DIR, ip, LOCAL_NAME);
    if (next) lastAdapter = next;
    if (moved) devices.invalidateInvitation();
    serverInfo = { ...serverInfo, ip };
    stopMDNS();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('network-change', moved);
    await runningServer.rebind(certData, listenOn(ip));
    relisten = false;
    pendingIP = null;
    startMDNS(serverInfo.port, ip);
    console.log(`[Main] QuickClip moved to https://${ip}:${serverInfo.port}`);
    if (moved) showBalloon('QuickClip', `Now at ${ip}. If your phone does not reconnect, scan a new pairing code.`);
  } catch (err) {
    console.error('[Main] Could not move to the new address; retrying:', err.message);
  } finally {
    rebinding = false;
  }
}

// ── Web contents hardening ──────────────────────────────────────────────────────
// The UI is bundled and never needs to open windows, navigate elsewhere, embed
// webviews, or use device permissions. Deny all of it for every web contents.
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen']);
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.session.setPermissionRequestHandler((_contents, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)));
  contents.session.setPermissionCheckHandler((_contents, permission) => ALLOWED_PERMISSIONS.has(permission));
});

// ── Single instance lock ────────────────────────────────────────────────────────
const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  console.log('[Main] Another instance is running — quitting.');
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// ── Create the main window ──────────────────────────────────────────────────────

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 820,
    height: 680,
    minWidth: 520,
    minHeight: 600,
    resizable: true,
    frame: true,
    transparent: false,
    show: false,
    title: 'QuickClip',
    icon: path.join(__dirname, '..', '..', 'assets', 'appIcon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error('[Window] Failed to load:', code, desc);
  });

  mainWindow.webContents.on('did-finish-load', () => {
    console.log('[Window] Content loaded successfully');
  });

  let crashReloads = 0;
  let lastCrashAt = 0;
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    console.error('[Window] Renderer process gone:', details.reason);
    if (app.isQuiting || details.reason === 'clean-exit') return;
    const now = Date.now();
    if (now - lastCrashAt > 60000) crashReloads = 0;
    lastCrashAt = now;
    if (++crashReloads <= 3 && mainWindow && !mainWindow.isDestroyed()) {
      setTimeout(() => {
        if (!app.isQuiting && mainWindow && !mainWindow.isDestroyed()) mainWindow.reload();
      }, 300).unref?.();
    }
  });

  // Close to tray only when a live tray icon exists; otherwise let the app quit cleanly.
  mainWindow.on('close', (e) => {
    if (!app.isQuiting && (typeof hasTray !== 'function' || hasTray())) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('ready-to-show', () => {
    console.log('[Window] ready-to-show fired — displaying window');
    mainWindow.center();
    mainWindow.show();
    mainWindow.focus();
    if (process.argv.includes('--dev')) {
      mainWindow.webContents.openDevTools();
    }
  });
}

// ── IPC Handlers ────────────────────────────────────────────────────────────────

function handleMain(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    const expected = mainWindow?.webContents?.mainFrame;
    if (expected && event?.senderFrame !== expected) {
      throw new Error('Unauthorized IPC sender');
    }
    return fn(event, ...args);
  });
}

function applySyncPaused(paused) {
  const next = Boolean(paused);
  syncPolicy.pause(next);
  setTrayPaused?.(next);
  broadcastSettings();
  if (next) {
    stopMonitoring();
    console.log('[Main] Sync paused by user');
  } else {
    startMonitoring();
    console.log('[Main] Sync resumed by user');
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('sync-pause-change', next);
  }
  return next;
}

function shareLocalFilePaths(filePaths) {
  syncPolicy.assert('file');
  if (!fileManager || !Array.isArray(filePaths) || filePaths.length === 0) return [];
  const sentFiles = [];
  const errors = [];
  for (const filePath of filePaths) {
    if (typeof filePath !== 'string' || !filePath) continue;
    try {
      const entry = fileManager.saveDesktopFile(filePath);
      sentFiles.push(entry);
      broadcastFileAvailable(entry);
    } catch (fileErr) {
      console.error('[IPC] Failed to save/send file:', filePath, fileErr.message);
      errors.push(`${path.basename(filePath)}: ${fileErr.message}`);
    }
  }
  if (sentFiles.length > 0) {
    showBalloon('QuickClip', `${sentFiles.length} ${sentFiles.length === 1 ? 'file' : 'files'} ready to share`);
  }
  if (errors.length > 0 && sentFiles.length === 0) {
    throw new Error(errors[0]);
  }
  if (errors.length > 0) {
    showBalloon('QuickClip', `Skipped ${errors.length} file(s): ${errors[0]}`);
  }
  return sentFiles;
}

function registerIPCHandlers() {
  handleMain('get-trusted-devices', () => devices.list().map(device => ({ ...device,
    connected: getConnectedDevices().some(client => client.deviceId === device.id) })));
  handleMain('set-device-permissions', (_event, id, patch) => devices.updatePermissions(id, patch));
  handleMain('revoke-device', (_event, id) => { devices.revoke(id); return true; });
  handleMain('disconnect-all', () => { devices.revokeAll(); return true; });
  handleMain('delete-file', (_event, id) => {
    const removed = fileManager.deleteFile(id);
    broadcastRaw(JSON.stringify({ type: 'history-changed' }));
    return removed;
  });
  handleMain('delete-files', (_event, ids) => {
    const result = fileManager.deleteFiles(ids);
    if (result.deletedCount > 0) {
      broadcastRaw(JSON.stringify({ type: 'history-changed' }));
    }
    return result;
  });
  handleMain('copy-history-item', (_event, id) => copyHistoryItem(id));
  handleMain('get-qr-code', async (_event, useIP) => {
    try {
      if (!syncPolicy.get().remoteAccess) throw new Error('Enable remote access before pairing');
      if (syncPolicy.get().requirePasscode && !config.pairingPasswordHash) throw new Error('Set a joining password first');
      const invitation = devices.invite(syncPolicy.get().requirePasscode ? config.pairingPasswordHash : '');
      const qr = await generateQRCode(serverUrl(useIP === true), invitation.token);
      return qr;
    } catch (err) {
      console.error('[IPC] get-qr-code error:', err.message);
      return '';
    }
  });

  handleMain('get-status', () => {
    const connected = getConnectedDevices();
    let adapterName = '';
    try {
      const match = getNetworkInterfaces?.().find((entry) => entry.address === serverInfo.ip);
      if (match) adapterName = match.name;
    } catch (_) { /* ignore */ }
    return {
      connected: connected.length > 0,
      connectedDevices: connected.length,
      deviceCount: connected.length,
      ip: serverInfo.ip,
      localIP: serverInfo.ip,
      port: serverInfo.port,
      adapterName,
      paused: syncPolicy.get().paused,
      serverUrl: serverUrl(),
    };
  });

  handleMain('get-sync-paused', () => syncPolicy.get().paused);
  handleMain('set-sync-paused', (_event, paused) => applySyncPaused(paused));
  handleMain('get-storage-usage', () => {
    if (fileManager && typeof fileManager.getStorageUsage === 'function') {
      return fileManager.getStorageUsage();
    }
    return { usedBytes: 0, quotaBytes: (config?.settings?.storageQuotaMB || 2048) * 1024 * 1024, freeBytes: 0 };
  });
  handleMain('get-network-interfaces', () => ({
    candidates: typeof getNetworkInterfaces === 'function' ? getNetworkInterfaces() : [],
    preferred: config?.networkInterface || null,
    activeIP: serverInfo.ip,
    port: serverInfo.port,
  }));
  handleMain('select-network-interface', (_event, preferred) => {
    selectNetwork(preferred || null);
    return true;
  });

  handleMain('get-history', () => {
    try {
      return getHistory();
    } catch (err) {
      console.error('[IPC] get-history error:', err.message);
      return [];
    }
  });

  handleMain('clear-history', () => {
    try {
      clearHistory();
      broadcastRaw(JSON.stringify({ type: 'history-changed' }));
      return true;
    } catch (err) {
      console.error('[IPC] clear-history error:', err.message);
      return false;
    }
  });

  handleMain('get-settings', () => {
    return { ...config.settings, hasPairingPassword: !!config.pairingPasswordHash };
  });

  handleMain('update-settings', (_event, settings) => {
    try {
      const validated = validateSettings(settings, config.settings);
      const pairingPasswordHash = 'pairingPassword' in settings ? hashPassword(settings.pairingPassword) : config.pairingPasswordHash;
      if (validated.requirePasscode && !pairingPasswordHash) throw new Error('Set a joining password first');
      const pairingChanged = validated.requirePasscode !== syncPolicy.get().requirePasscode || pairingPasswordHash !== config.pairingPasswordHash;
      const nextConfig = { ...config, settings: validated, pairingPasswordHash };
      if (settings.deviceReview !== undefined) {
        if (!('pairingPassword' in settings)) throw new Error('Device review requires a password change');
        devices.applyReview(settings.deviceReview, () => saveConfig(nextConfig));
      } else {
        if ('pairingPassword' in settings && config.pairingPasswordHash && devices.list().length) throw new Error('Review trusted devices before changing the password');
        saveConfig(nextConfig);
      }
      config = nextConfig;
      syncPolicy.update(validated);
      if (pairingChanged) devices.invalidateInvitation();
      runningServer.enforceAccess();
      trimHistory();
      broadcastSettings();
      broadcastRaw(JSON.stringify({ type: 'history-changed' }));
      return true;
    } catch (err) {
      console.error('[IPC] update-settings error:', err.message);
      return false;
    }
  });

  handleMain('preview-file', async (_event, id) => {
    const file = typeof id === 'string' && fileManager?.getFile(id);
    const info = file && require('../pwa/file-preview').profile(file);
    if (!info) throw new Error('Preview unavailable');
    const handle = await fs.promises.open(file.path, 'r');
    try {
      const { size } = await handle.stat();
      if (size > info.limit) throw new Error('File too large to preview');
      const capacity = Math.min(size, info.limit) + 1;
      const bytes = Buffer.allocUnsafe(capacity);
      let offset = 0;
      while (offset < capacity) {
        const { bytesRead } = await handle.read(bytes, offset, capacity - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
        if (offset > info.limit) throw new Error('File too large to preview');
      }
      return { bytes: bytes.subarray(0, offset), type: info.type };
    } finally { await handle.close(); }
  });

  handleMain('get-files', () => {
    try {
      return fileManager ? fileManager.listFiles() : [];
    } catch (err) {
      console.error('[IPC] get-files error:', err.message);
      return [];
    }
  });

  handleMain('open-file', async (_event, filePathOrId) => {
    try {
      if (fileManager) {
        const allFiles = fileManager.listFiles();
        const found = allFiles.find(f => f.id === filePathOrId || f.path === filePathOrId);
        if (found) {
          // 'opened', or 'revealed' when the type is shown in Explorer instead of launched.
          return await fileManager.openFile(found.id) || false;
        }
      }
      console.warn('[IPC] open-file rejected unauthorized path or unknown file:', filePathOrId);
      return false;
    } catch (err) {
      console.error('[IPC] open-file error:', err.message);
      return false;
    }
  });

  handleMain('get-server-info', () => {
    return { ip: serverInfo.ip, port: serverInfo.port };
  });

  handleMain('show-in-explorer', (_event, filePathOrId) => {
    try {
      if (fileManager) {
        const allFiles = fileManager.listFiles();
        const found = allFiles.find(f => f.id === filePathOrId || f.path === filePathOrId);
        if (found) {
          fileManager.revealFile(found.id);
          return true;
        }
      }
      console.warn('[IPC] show-in-explorer rejected unauthorized path:', filePathOrId);
      return false;
    } catch (err) {
      console.error('[IPC] show-in-explorer error:', err.message);
      return false;
    }
  });

  handleMain('download-ca-cert', async () => {
    try {
      const caPath = path.join(DATA_DIR, 'certs', 'ca.crt');
      if (!fs.existsSync(caPath)) {
        console.error('[IPC] CA cert not found at:', caPath);
        return false;
      }
      const { dialog } = require('electron');
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'Save QuickClip CA Certificate',
        defaultPath: path.join(app.getPath('downloads'), 'QuickClip-CA.crt'),
        filters: [
          { name: 'Certificates', extensions: ['crt'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      });
      if (result.canceled || !result.filePath) return false;
      fs.copyFileSync(caPath, result.filePath);
      shell.showItemInFolder(result.filePath);
      return true;
    } catch (err) {
      console.error('[IPC] download-ca-cert error:', err.message);
      return false;
    }
  });

  handleMain('select-and-send-files', async () => {
    syncPolicy.assert('file');
    if (!fileManager) return [];
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Files to Share with Mobile Devices',
      properties: ['openFile', 'multiSelections'],
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return [];
    }
    return shareLocalFilePaths(result.filePaths);
  });

  handleMain('share-file-paths', (_event, filePaths) => shareLocalFilePaths(filePaths));
}

// ── Event forwarding (main → renderer) ──────────────────────────────────────────

function setupEventForwarding() {
  // Clipboard changes (local) → renderer + broadcast to devices
  onClipboardChange((item) => {
    // Forward to renderer UI
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('clipboard-change', item);
    }

    // Broadcast to connected WebSocket clients (only local changes)
    if (item.source === 'local') {
      broadcastClipboard(item);
    }
  });

  // Device connect/disconnect → renderer + tray tooltip
  onDeviceConnect((device) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('device-connect', device);
    }
    const count = getConnectedDevices().length;
    updateTooltip(count > 0 ? `QuickClip - ${count} device(s) connected` : 'QuickClip - No devices');
    showBalloon('QuickClip', `Device connected (${device.address})`);
  });

  onDeviceDisconnect((device) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('device-disconnect', device);
    }
    const count = getConnectedDevices().length;
    updateTooltip(count > 0 ? `QuickClip - ${count} device(s) connected` : 'QuickClip - No devices');
  });

  // File received from device → renderer + balloon
  onFileReceived((fileEntry) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('file-received', fileEntry);
    }
    showBalloon('QuickClip', `File received: ${fileEntry.name}`);
  });

  // Pause / Resume sync from tray
  onPauseToggle((paused) => {
    applySyncPaused(paused);
  });
}

// ── App lifecycle ───────────────────────────────────────────────────────────────

app.on('ready', async () => {
  if (!gotLock) return;
  try {
    console.log('[Main] App ready — initializing…');

    // 1. Load / create config
    DATA_DIR = migrateData(LEGACY_DATA_DIR, path.join(app.getPath('userData'), 'runtime'));
    try {
      if (retireLegacyCertificates(LEGACY_DATA_DIR, DATA_DIR)) console.log('[Main] Removed legacy certificate copies');
    } catch (err) {
      console.error('[Main] Could not remove legacy certificates:', err.message);
    }
    CONFIG_PATH = path.join(DATA_DIR, 'config.json');
    config = loadConfig();
    devices = createDeviceStore(DATA_DIR);
    syncPolicy = createPolicy(config.settings);
    configure({ dataDir: DATA_DIR, syncPolicy });
    const localIP = getLocalIP(config.networkInterface);
    const port = config.port || DEFAULT_PORT;
    serverInfo = { ip: localIP, port };
    lastAdapter = getNetworkInterfaces().find((entry) => entry.address === localIP) || null;

    // 2. Generate TLS certificates
    certData = await generateCertificates(DATA_DIR, localIP, LOCAL_NAME);

    // 3. Create file manager
    fileManager = createFileManager(DATA_DIR, syncPolicy);

    // 4. Wire up event forwarding before accepting connections so early reconnects are never missed
    setupEventForwarding();

    // 5. Start HTTPS + WS server
    runningServer = createServer(certData, {
      port,
      devices,
      dataDir: DATA_DIR,
      fileManager,
      getHistoryFn: getHistory,
      writeToClipboardFn: writeToClipboard,
      getImagePathFn: getImagePath,
      policy: syncPolicy,
      ...listenOn(localIP),
    });
    await new Promise((resolve, reject) => {
      runningServer.httpsServer.once('listening', resolve);
      runningServer.httpsServer.once('error', reject);
    });

    // 6. Start clipboard monitoring
    startMonitoring();

    // 7. Create the hidden main window
    createMainWindow();
    if (certData.rotated) {
      // Phones that trusted the old CA must install the new one.
      dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: 'Reinstall the QuickClip certificate on your phone',
        message: 'QuickClip has a new certificate. Phones cannot connect until you install it on them.',
        detail: (LOCAL_NAME ? 'Phones now find this PC by its name, so they stay connected when its network address changes. ' : '')
          + 'The certificate can only vouch for this PC and local-network addresses, so it cannot be misused for real websites.\n\n'
          + 'On your iPhone:\n1. Settings > General > VPN & Device Management: remove the old QuickClip profile.\n'
          + '2. On the Pair tab here, select Download CA Certificate and install it on the iPhone.\n'
          + '3. Settings > General > About > Certificate Trust Settings: enable full trust for the new QuickClip CA.\n'
          + '4. Create a pairing code here and scan it. If QuickClip is on the Home Screen, delete it and add it again from the new page.\n\n'
          + 'Each phone then appears as a new entry in Trusted Devices; you can remove its old one.',
      }).then(() => acknowledgeRotation(DATA_DIR)).catch((err) => console.error('[Main] Rotation notice failed:', err.message));
    }

    // 8. Register IPC handlers
    registerIPCHandlers();
    let retainedItems = '';
    expiryTimer = setInterval(() => {
      const current = JSON.stringify([getHistory().map((item) => item.id), fileManager.listSharedFiles().map((item) => item.id)]);
      if (current !== retainedItems) {
        retainedItems = current;
        broadcastRaw(JSON.stringify({ type: 'history-changed' }));
      }
    }, 15000);
    expiryTimer.unref();

    // 9. Create system tray
    createTray(mainWindow, ICON_PATH, {
      getState: () => ({ candidates: getNetworkInterfaces(), preferred: config.networkInterface, activeIP: serverInfo.ip }),
      select: selectNetwork,
    });

    // 10. Advertise via mDNS
    startMDNS(port, localIP);

    // 11. Follow later address changes
    networkTimer = setInterval(checkNetwork, NETWORK_CHECK_MS);
    networkTimer.unref();
    powerMonitor.on('resume', () => { relisten = true; checkNetwork(); });

    console.log(`[Main] QuickClip running at https://${localIP}:${port}`);
  } catch (err) {
    console.error('[Main] Fatal initialisation error:', err);
    dialog.showErrorBox('QuickClip could not start', `${err.message}\nYour original data has been preserved.`);
    app.quit();
  }
});

app.on('before-quit', () => {
  app.isQuiting = true;
  stopMonitoring();
  clearInterval(expiryTimer);
  clearInterval(networkTimer);
  clearHistory();
  if (runningServer) {
    for (const client of runningServer.wss.clients) client.terminate();
    runningServer.wss.close();
    runningServer.httpsServer.close();
    runningServer.httpsServer.closeAllConnections?.();
  }
  stopMDNS();
});

app.on('window-all-closed', () => {
  // On Windows, keep the app running in the tray
  // (app.quit() is NOT called here on purpose)
});

app.on('activate', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});
