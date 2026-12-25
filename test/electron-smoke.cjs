const { hashPassword } = require('../src/main/pairing-password');
const customPassword = 'My joining password! 42';
'use strict';

// Isolated real-Electron smoke check. Startup compatibility reads the real
// clipboard without logging or changing it. Transfers use a fake clipboard,
// temporary certificates/data, and hidden windows.
const { app, BrowserWindow, session, nativeImage, ipcMain } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { load, fakeClipboard } = require('./helpers');
const { createPolicy } = require('../src/main/settings');
const { generateCertificates } = require('../src/main/certificates');
const api = require('../src/main/server');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quickclip-electron-test-'));
app.setPath('userData', path.join(root, 'electron'));
app.disableHardwareAcceleration();
let server, phone, desktop;
const isolatedElectron = { ...fakeClipboard(), nativeImage, shell: {} };
const copied = isolatedElectron.state;
const sampleImage = (shade) => nativeImage.createFromBitmap(Buffer.alloc(400 * 300 * 4, shade), { width: 400, height: 300 }).toPNG();
let pollClipboard;
const monitor = load('src/main/clipboard-monitor.js', { electron: isolatedElectron }, {
  setInterval: (callback) => { pollClipboard = callback; return 1; }, clearInterval() {},
});
const policy = createPolicy();
const fileManager = load('src/main/file-manager.js', { electron: isolatedElectron }).createFileManager(root);

// Opening a new invitation in the same tab triggers the page's own reload, which
// can abort loadURL's promise; the page state is asserted separately.
async function openInvitation(url) {
  await phone.loadURL(url).catch((err) => { if (!['ERR_ABORTED', 'ERR_FAILED'].includes(err.code)) throw err; });
}

async function eventually(window, expression) {
  for (let i = 0; i < 200; i++) {
    if (await window.webContents.executeJavaScript(expression)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`UI condition not met: ${expression}`);
}

// Drive Chromium's drag pipeline with disk-backed Files. A synthetic File
// created in page JavaScript has no path for Electron's webUtils to resolve.
async function dropFiles(window, files) {
  const wc = window.webContents;
  const point = await wc.executeJavaScript(`(() => {
    const rect = document.querySelector('.dropzone-title').getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`);
  wc.debugger.attach();
  try {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await wc.debugger.sendCommand('Input.dispatchDragEvent', {
        type, ...point, data: { items: [], files, dragOperationsMask: 1 },
      });
    }
  } finally {
    wc.debugger.detach();
  }
}

app.whenReady().then(async () => {
  // The transport tests below use a fake clipboard. Check the actual API too, without
  // writing: an installed QuickClip would sync anything this test copied.
  const realElectron = require('electron');
  for (const method of ['readText', 'writeText', 'read', 'write']) {
    assert.equal(typeof realElectron.clipboard[method], 'function', `Unsupported clipboard API: ${method}`);
  }
  assert.equal(typeof await realElectron.clipboard.readText(), 'string');
  const [realItem] = await realElectron.clipboard.read();
  assert.ok(Array.isArray(realItem.types));
  const newItem = new realElectron.ClipboardItem({ 'image/png': new Blob([sampleImage(200)], { type: 'image/png' }) });
  assert.deepEqual(Buffer.from(await (await newItem.getType('image/png')).arrayBuffer()), sampleImage(200));
  const pollErrors = [];
  const startupMonitor = load('src/main/clipboard-monitor.js', { electron: realElectron }, {
    setInterval: () => 1, clearInterval() {}, performance, console: { error: (...args) => pollErrors.push(args.join(' ')) },
  });
  startupMonitor.configure({ dataDir: path.join(root, 'startup'), syncPolicy: policy });
  await startupMonitor.startMonitoring();
  startupMonitor.stopMonitoring();
  // Another app may hold the clipboard at this moment; any other failure is a bug.
  assert.deepEqual(pollErrors.filter((message) => !message.includes('in use by another app')), []);
  assert.equal(startupMonitor.getHistory().length, 0);
  monitor.configure({ dataDir: root, syncPolicy: policy });
  await monitor.startMonitoring();
  copied.image = sampleImage(200);
  await pollClipboard(); await pollClipboard();
  assert.equal(monitor.getHistory().length, 1);
  copied.image = sampleImage(100);
  await pollClipboard();
  assert.equal(monitor.getHistory().length, 2);
  monitor.clearHistory(); copied.image = Buffer.alloc(0); await pollClipboard();
  const cert = await generateCertificates(root, '127.0.0.1');
  server = api.createServer(cert, { host: '127.0.0.1', port: 0, dataDir: root, fileManager,
    policy, getHistoryFn: monitor.getHistory, getImagePathFn: monitor.getImagePath, writeToClipboardFn: monitor.writeToClipboard });
  await once(server.httpsServer, 'listening');
  const base = `https://127.0.0.1:${server.httpsServer.address().port}`;
  const errors = [];
  const isolatedSession = session.fromPartition('quickclip-smoke');
  isolatedSession.setCertificateVerifyProc((request, callback) => callback(request.hostname === '127.0.0.1' ? 0 : -3));
  phone = new BrowserWindow({ show: false, width: 390, height: 844, webPreferences: { offscreen: true, session: isolatedSession, backgroundThrottling: false } });
  phone.webContents.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1');
  phone.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
  const protectedInvitation = server.devices.invite(hashPassword(customPassword));
  await phone.loadURL(base + '/');
  await eventually(phone, "document.querySelector('#overlay-status').textContent.includes('Scan QR')");
  await openInvitation(`${base}/#invitation=${protectedInvitation.token}`);
  await eventually(phone, "!document.querySelector('#pairing-form').hidden");
  await eventually(phone, `(() => {
    const overlay = document.querySelector('#connection-overlay');
    const input = document.querySelector('#pairing-passcode');
    const style = getComputedStyle(overlay), rect = input.getBoundingClientRect();
    return style.display !== 'none' && Number(style.opacity) === 1 && style.pointerEvents !== 'none'
      && rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight
      && document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === input;
  })()`);
  fs.mkdirSync(path.resolve(__dirname, '../.test-output'), { recursive: true });
  await new Promise(resolve => setTimeout(resolve, 400));
  fs.writeFileSync(path.resolve(__dirname, '../.test-output/phone-password.png'), (await phone.webContents.capturePage()).toPNG());
  await phone.webContents.executeJavaScript('window.location.reload()');
  await eventually(phone, "!document.querySelector('#pairing-form').hidden");
  assert.equal(server.devices.list().length, 0);
  const wrongPasscode = customPassword === '000000' ? '111111' : '000000';
  await phone.webContents.executeJavaScript(`document.querySelector('#pairing-passcode').value = '${wrongPasscode}'; document.querySelector('#pairing-form').requestSubmit()`);
  await eventually(phone, "document.querySelector('#pairing-error').textContent.includes('Incorrect')");
  assert.equal(server.devices.list().length, 0);
  await phone.webContents.executeJavaScript(`document.querySelector('#pairing-passcode').value = '${customPassword}'; document.querySelector('#pairing-form').requestSubmit()`);
  await eventually(phone, "document.querySelector('#status-text').textContent === 'Connected'");
  assert.equal(await phone.webContents.executeJavaScript("getComputedStyle(document.querySelector('#connection-overlay')).display"), 'none');
  assert.deepEqual(server.devices.list().map((device) => device.name), ['iPhone · Safari']);
  // Scanning a new code in the same browser replaces its entry instead of adding a duplicate.
  const firstCredential = await phone.webContents.executeJavaScript("localStorage.getItem('quickclip_device_token')");
  await openInvitation(`${base}/#invitation=${server.devices.invite(hashPassword(customPassword)).token}`);
  await eventually(phone, "!document.querySelector('#pairing-form').hidden");
  await phone.webContents.executeJavaScript(`document.querySelector('#pairing-passcode').value = '${customPassword}'; document.querySelector('#pairing-form').requestSubmit()`);
  await eventually(phone, `localStorage.getItem('quickclip_device_token') !== ${JSON.stringify(firstCredential)} && document.querySelector('#status-text').textContent === 'Connected'`);
  assert.equal(server.devices.list().length, 1, 're-pairing did not add a duplicate');
  assert.equal(server.devices.authenticate(firstCredential), null, 'the replaced credential was revoked');
  await phone.webContents.executeJavaScript(`
    window.smokeCopied = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      read: async () => [{ types: ['text/plain'], getType: async () => new Blob(['phone smoke text'], {type:'text/plain'}) }],
      writeText: async (value) => { window.smokeCopied = value; },
      write: async (items) => { window.smokeCopied = await (await items[0].getType('image/png')).arrayBuffer(); }
    } });
    document.querySelector('#btn-send-clipboard').click();
  `);
  await eventually(phone, "document.querySelector('#delivery-status').textContent === 'Sent to Windows'");
  assert.equal(copied.text, 'phone smoke text');

  const png = sampleImage(200);
  const result = await monitor.writeToClipboard({ type: 'image', content: png }, 'local');
  assert.equal(result.ok, true, result.error);
  api.broadcastClipboard(monitor.getHistory()[0]);
  await eventually(phone, "!!document.querySelector('.image-thumb img')");
  await phone.webContents.executeJavaScript("document.querySelector('.image-thumb').closest('.item-card').click()");
  await eventually(phone, 'window.smokeCopied instanceof ArrayBuffer');
  const copiedPNG = Buffer.from(await phone.webContents.executeJavaScript('Array.from(new Uint8Array(window.smokeCopied))'));
  assert.deepEqual(nativeImage.createFromBuffer(copiedPNG).toBitmap(), nativeImage.createFromBuffer(png).toBitmap());

  await phone.webContents.executeJavaScript(`
    navigator.clipboard.read = async () => [{ types: ['image/png'], getType: async () => new Blob([Uint8Array.from(${JSON.stringify([...png])})], {type:'image/png'}) }];
    document.querySelector('#btn-send-clipboard').click();
  `);
  await eventually(phone, "document.querySelector('#delivery-status').textContent === 'Sent to Windows'");
  assert.deepEqual(nativeImage.createFromBuffer(copied.image).toBitmap(), nativeImage.createFromBuffer(png).toBitmap());
  // Validate malformed-but-PNG-shaped bytes using the real decoder too.
  const broken = Buffer.from(png.subarray(0, 24));
  assert.equal((await monitor.writeToClipboard({ type: 'image', content: broken })).ok, false);

  policy.pause(true); api.broadcastSettings();
  await eventually(phone, "document.querySelector('#btn-send-file').disabled && document.querySelector('#status-text').textContent.includes('paused')");
  policy.pause(false); api.broadcastSettings();
  await eventually(phone, "!document.querySelector('#btn-send-file').disabled");
  await phone.reload();
  await eventually(phone, "document.querySelector('#status-text').textContent === 'Connected' && !!document.querySelector('.image-thumb img')");
  assert.equal(await phone.webContents.executeJavaScript("getComputedStyle(document.querySelector('#retry-clipboard')).display"), 'none');
  assert.equal(await phone.webContents.executeJavaScript("document.querySelector('#btn-send-clipboard').disabled"), false);

  // Desktop exercises the production preload and renderer with an isolated IPC backend.
  let savedPasswordHash = '';
  const codesByIP = [];
  const handlers = {
    'get-qr-code': async (_event, useIP) => {
      codesByIP.push(useIP);
      const invitation = server.devices.invite(policy.get().requirePasscode ? savedPasswordHash : '');
      const qr = await require('../src/main/network').generateQRCode(base, invitation.token);
      return qr;
    }, 'get-status': () => ({ ip: '127.0.0.1', port: 8443, serverUrl: 'https://my-pc.local:8443', deviceCount: 1, adapterName: 'Wi-Fi', paused: policy.get().paused }),
    'get-sync-paused': () => policy.get().paused,
    'set-sync-paused': (_event, paused) => { policy.pause(paused); api.broadcastSettings(); return policy.get().paused; },
    'get-storage-usage': () => fileManager.getStorageUsage(),
    'get-network-interfaces': () => ({ candidates: [{ name: 'Wi-Fi', address: '127.0.0.1' }], preferred: null, activeIP: '127.0.0.1', port: 8443 }),
    'get-history': monitor.getHistory, 'get-files': () => fileManager.listFiles(), 'get-settings': () => ({ ...policy.get(), hasPairingPassword: !!savedPasswordHash }),
    'share-file-paths': (_event, paths) => {
      policy.assert('file');
      return paths.map(source => {
        const entry = fileManager.saveDesktopFile(source);
        api.broadcastFileAvailable(entry);
        return entry;
      });
    },
    'delete-file': (_event, id) => fileManager.deleteFile(id),
    'delete-files': (_event, ids) => fileManager.deleteFiles(ids),
    'preview-file': (_event, id) => {
      const file = fileManager.getFile(id);
      const info = file && require('../src/pwa/file-preview').profile(file);
      if (!info) throw new Error('Preview unavailable');
      return { bytes: fs.readFileSync(file.path), type: info.type };
    },
    'get-server-info': () => ({}),
    'get-trusted-devices': () => server.devices.list().map(device => ({ ...device,
      connected: api.getConnectedDevices().some(client => client.deviceId === device.id) })),
    'set-device-permissions': (_event, id, patch) => server.devices.updatePermissions(id, patch),
    'revoke-device': (_event, id) => server.devices.revoke(id),
    'disconnect-all': () => server.devices.revokeAll(),
    'copy-history-item': (_event, id) => monitor.copyHistoryItem(id),
    'update-settings': (_event, settings) => {
      const save = () => { if (settings.pairingPassword) savedPasswordHash = hashPassword(settings.pairingPassword); policy.update(settings); };
      if (settings.deviceReview) server.devices.applyReview(settings.deviceReview, save); else save();
      server.enforceAccess(); monitor.trimHistory(); return true;
    },
  };
  for (const [name, handler] of Object.entries(handlers)) ipcMain.handle(name, handler);
  desktop = new BrowserWindow({ show: false, width: 820, height: 800, webPreferences: {
    offscreen: true, preload: path.resolve(__dirname, '../src/main/preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } });
  desktop.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
  await desktop.loadFile(path.resolve(__dirname, '../src/renderer/index.html'));
  await eventually(desktop, "!!document.querySelector('.clip-copy-btn')");
  await desktop.webContents.executeJavaScript("document.querySelector('[data-tab=files]').click()");
  const sources = ['Résumé 1.txt', 'notes 2.txt'].map(name => path.join(root, name));
  for (const source of sources) fs.writeFileSync(source, 'Contents of ' + path.basename(source));
  await dropFiles(desktop, sources);
  await eventually(desktop, "document.querySelectorAll('#filesList .file-item').length === 2 && !document.querySelector('#fileDropzone.drag-over')");
  await eventually(phone, "document.querySelectorAll('#files-list .item-card').length === 2");
  const dropped = fileManager.listFiles();
  assert.deepEqual(Array.from(dropped, item => item.name), sources.map(source => path.basename(source)));
  // Exercise Save through the real ticket and download routes. Capture the
  // file just before the phone would open its native share sheet.
  await phone.webContents.executeJavaScript(`
    document.querySelector('[data-tab=files]').click();
    window.savedDrops = new Map();
    Object.defineProperties(navigator, {
      canShare: { configurable: true, value: () => true },
      share: { configurable: true, value: async ({ files: [file] }) => {
        window.savedDrops.set(file.name, await file.text());
      } },
    });
    document.querySelectorAll('#files-list .item-action-btn').forEach(button => button.click());
  `);
  await eventually(phone, 'window.savedDrops.size === 2');
  for (const item of dropped) {
    assert.equal(item.origin, 'desktop');
    const downloaded = await phone.webContents.executeJavaScript(`window.savedDrops.get(${JSON.stringify(item.name)})`);
    assert.equal(downloaded, 'Contents of ' + item.name);
  }
  await phone.webContents.executeJavaScript(`
    delete navigator.share; delete navigator.canShare; delete window.savedDrops;
    document.querySelector('[data-tab=clipboard]').click();
  `);
  fileManager.deleteFiles(dropped.map(item => item.id));
  for (const source of sources) assert.equal(fs.readFileSync(source, 'utf8'), 'Contents of ' + path.basename(source));
  api.broadcastRaw(JSON.stringify({ type: 'history-changed' }));
  await eventually(phone, "!document.querySelector('#files-list .item-card')");
  await desktop.webContents.executeJavaScript("document.querySelector('[data-tab=pair]').click()");
  console.log('PASS: disk-backed desktop drop, phone listing and authenticated downloads, originals preserved.');
  await desktop.webContents.executeJavaScript("document.querySelector('#requirePasscode').click()");
  await eventually(desktop, "!document.querySelector('#pairingPasswordForm').hidden");
  await desktop.webContents.executeJavaScript("document.querySelector('#pairingPassword').value = 'My joining password! 42'; document.querySelector('#pairingPasswordForm').requestSubmit()");
  await eventually(desktop, "document.querySelector('#toastContainer').textContent.includes('Password saved') && !document.querySelector('#requirePasscode').disabled");
  assert.equal(policy.get().requirePasscode, true);
  // Pairing uses the PC's name unless the user switches the code on screen to the IP address.
  assert.equal(await desktop.webContents.executeJavaScript("document.querySelector('#serverUrl').textContent"), 'https://my-pc.local:8443');
  assert.equal(codesByIP.at(-1), false);
  await desktop.webContents.executeJavaScript("document.querySelector('#pairByIP').click()");
  await eventually(desktop, "document.querySelector('#serverUrl').textContent === 'https://127.0.0.1:8443' && !document.querySelector('#pairByIP').disabled && !!document.querySelector('#qrCodeImage.loaded')");
  assert.equal(codesByIP.at(-1), true);
  fs.mkdirSync(path.resolve(__dirname, '../.test-output'), { recursive: true });
  await new Promise(resolve => setTimeout(resolve, 4000));
  fs.writeFileSync(path.resolve(__dirname, '../.test-output/pairing-passcode.png'), (await desktop.webContents.capturePage()).toPNG());
  await desktop.webContents.executeJavaScript("document.documentElement.classList.add('dark-mode')");
  await new Promise(resolve => setTimeout(resolve, 400));
  fs.writeFileSync(path.resolve(__dirname, '../.test-output/pairing-password-dark.png'), (await desktop.webContents.capturePage()).toPNG());
  await desktop.webContents.executeJavaScript("document.documentElement.classList.remove('dark-mode')");
  desktop.setSize(820, 680);
  const offline = server.devices.pair(server.devices.invite().token, 'iPad · Safari');
  const previousPasswordHash = savedPasswordHash;
  await desktop.webContents.executeJavaScript("document.querySelector('#pairingPassword').value = 'Changed password!'; document.querySelector('#pairingPasswordForm').requestSubmit()");
  await eventually(desktop, "document.querySelector('#passwordDeviceReview').open");
  await desktop.webContents.executeJavaScript("document.querySelector('#reviewRemoveAll').click(); document.querySelector('#reviewCancel').click()");
  assert.equal(server.devices.list().length, 2);
  assert.equal(savedPasswordHash, previousPasswordHash);
  await desktop.webContents.executeJavaScript("document.querySelector('#pairingPasswordForm').requestSubmit()");
  await eventually(desktop, "document.querySelector('#passwordDeviceReview').open");
  await desktop.webContents.executeJavaScript(`
    document.querySelector('#reviewRemoveAll').click(); document.querySelector('#reviewKeepAll').click();
    const rows = document.querySelectorAll('.review-device');
    rows[0].querySelector('[data-permission=write]').click();
    document.querySelectorAll('.review-device')[1].querySelector('.review-keep').click();
  `);
  await new Promise(resolve => setTimeout(resolve, 400));
  fs.writeFileSync(path.resolve(__dirname, '../.test-output/password-device-review.png'), (await desktop.webContents.capturePage()).toPNG());
  assert.equal(server.devices.list().length, 2);
  assert.equal(savedPasswordHash, previousPasswordHash);
  await desktop.webContents.executeJavaScript("document.querySelector('#reviewApply').click()");
  await eventually(desktop, "!document.querySelector('#passwordDeviceReview').open && !document.querySelector('#requirePasscode').disabled");
  assert.notEqual(savedPasswordHash, previousPasswordHash);
  assert.equal(server.devices.authenticate(offline.token), null);
  assert.equal(server.devices.allows(server.devices.list()[0].id, 'write'), false);
  await eventually(phone, "document.querySelector('#btn-send-clipboard').disabled");
  server.devices.updatePermissions(server.devices.list()[0].id, { write: true });
  await desktop.webContents.executeJavaScript("document.querySelector('#requirePasscode').click()");
  await eventually(desktop, "document.querySelector('#pairingPasswordForm').hidden && !document.querySelector('#requirePasscode').disabled");
  assert.equal(policy.get().requirePasscode, false);
  await desktop.webContents.executeJavaScript("document.querySelector('.clip-copy-btn').click()");
  await eventually(desktop, "document.querySelector('.clip-copy-btn').textContent === 'Copied ✓'");
  await desktop.webContents.executeJavaScript("document.querySelector('[data-tab=clipboard]').click()");
  await eventually(desktop, "document.querySelector('#panel-clipboard').classList.contains('active') && !document.querySelector('#panel-pair').classList.contains('active')");
  // Wait for existing card-entry animations before capturing the visible layout.
  await new Promise((resolve) => setTimeout(resolve, 600));
  const out = path.resolve(__dirname, '../.test-output'); fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'phone.png'), (await phone.webContents.capturePage()).toPNG());
  fs.writeFileSync(path.join(out, 'desktop.png'), (await desktop.webContents.capturePage()).toPNG());
  await desktop.webContents.executeJavaScript("document.querySelector('[data-tab=settings]').click()");
  await eventually(desktop, "document.querySelector('#trustedDevices').textContent.includes('Remove')");
  await eventually(desktop, "document.querySelector('#panel-settings').classList.contains('active')");
  await desktop.webContents.executeJavaScript("document.querySelector('#trustedDevices').scrollIntoView({block:'start'})");
  await new Promise((resolve) => setTimeout(resolve, 600));
  fs.writeFileSync(path.join(out, 'security-settings.png'), (await desktop.webContents.capturePage()).toPNG());
  const deviceId = server.devices.list()[0].id;
  // Documentation captures use the real renderers and isolated sample content.
  monitor.clearHistory();
  await monitor.writeToClipboard({ type: 'text', content: 'Project notes\nReview the mockups and share the final files.' }, 'local');
  api.broadcastClipboard(monitor.getHistory()[0]);
  const sampleFile = fileManager.saveFile(Buffer.from('Review the mockups and share the final files.'), 'Project notes.txt');
  api.broadcastFileAvailable(sampleFile);
  await phone.reload();
  await eventually(phone, "document.querySelector('#status-text').textContent === 'Connected' && document.body.textContent.includes('Project notes')");
  await new Promise(resolve => setTimeout(resolve, 500));
  fs.writeFileSync(path.join(out, 'phone-clipboard-current.png'), (await phone.webContents.capturePage()).toPNG());
  await phone.webContents.executeJavaScript("document.querySelector('[data-tab=files]').click()");
  await new Promise(resolve => setTimeout(resolve, 500));
  fs.writeFileSync(path.join(out, 'phone-files-current.png'), (await phone.webContents.capturePage()).toPNG());
  await phone.webContents.executeJavaScript("document.querySelector('[data-tab=clipboard]').click()");
  desktop.setSize(820, 620);
  await desktop.reload();
  await eventually(desktop, "document.body.textContent.includes('Project notes')");
  for (const tab of ['clipboard', 'files', 'settings']) {
    if (tab === 'settings') desktop.setSize(820, 1020);
    await desktop.webContents.executeJavaScript(`document.querySelector('[data-tab=${tab}]').click()`);
    await new Promise(resolve => setTimeout(resolve, 600));
    fs.writeFileSync(path.join(out, 'windows-' + tab + '-current.png'), (await desktop.webContents.capturePage()).toPNG());
  }
  desktop.setSize(820, 680);
  await desktop.webContents.executeJavaScript("document.querySelector('[data-tab=pair]').click(); document.querySelector('.connection-badge').click()");
  await new Promise(resolve => setTimeout(resolve, 600));
  fs.writeFileSync(path.join(out, 'windows-devices-current.png'), (await desktop.webContents.capturePage()).toPNG());
  await desktop.webContents.executeJavaScript("document.querySelector('#deviceDrawer').close(); document.querySelector('[data-tab=settings]').click()");
  // Restore the image fixture needed by permission regression checks below.
  await monitor.writeToClipboard({ type: 'image', content: png }, 'local');
  api.broadcastClipboard(monitor.getHistory()[0]);
  const permissions = patch => desktop.webContents.executeJavaScript(`window.quickclip.setDevicePermissions(${JSON.stringify(deviceId)}, ${JSON.stringify(patch)})`);
  await permissions({ view: false });
  await eventually(phone, "document.querySelectorAll('.item-card').length === 0 && document.querySelector('#status-text').textContent === 'Connected'");
  assert.equal(await phone.webContents.executeJavaScript("document.querySelector('#btn-send-clipboard').disabled"), false);
  await permissions({ view: true, write: false });
  await eventually(phone, "!!document.querySelector('.image-thumb img') && document.querySelector('#btn-send-clipboard').disabled");
  await permissions({ write: true });
  await eventually(phone, "!document.querySelector('#btn-send-clipboard').disabled");
  // Simulate a lost connection before Windows changes View. No close code can
  // tell the phone to clear its history, and reconnect must still stay empty.
  for (const client of server.wss.clients) client.terminate();
  server.devices.updatePermissions(deviceId, { view: false });
  await eventually(phone, "document.querySelectorAll('.item-card').length === 0");
  await eventually(phone, "document.querySelector('#status-text').textContent === 'Connected'");
  assert.equal(await phone.webContents.executeJavaScript("document.querySelectorAll('.item-card').length"), 0);
  await permissions({ view: true });
  await eventually(phone, "!!document.querySelector('.image-thumb img')");
  await desktop.webContents.executeJavaScript("document.querySelector('#settingRemoteAccess').click()");
  await eventually(phone, "document.body.textContent.includes('Access is off on Windows')");
  assert.equal(await phone.webContents.executeJavaScript("document.querySelectorAll('.item-card').length"), 0);
  await desktop.webContents.executeJavaScript("document.querySelector('#settingRemoteAccess').click()");
  await eventually(phone, "document.querySelector('#status-text').textContent === 'Connected'");
  await desktop.webContents.executeJavaScript("document.querySelector('#trustedDevices .device-remove').click()");
  await eventually(phone, "document.body.textContent.includes('Device access was removed')");
  assert.equal(await phone.webContents.executeJavaScript("localStorage.getItem('quickclip_device_token')"), null);

  // Batch file filtering, multi-selection, and confirmation modal checks.
  const largeImgPng = nativeImage.createFromBitmap(Buffer.alloc(700 * 500 * 4, 180), { width: 700, height: 500 }).toPNG();
  const extraFiles = [
    fileManager.saveFile(Buffer.concat([largeImgPng, Buffer.alloc(1200 * 1024, 0)]), 'holiday-photo.png'),
    fileManager.saveFile(Buffer.alloc(500, 66), 'archive-old.zip'),
  ];
  const localSrc = path.join(root, 'desktop-report.pdf');
  fs.writeFileSync(localSrc, '%PDF-1.4\nreport');
  const desktopSample = fileManager.saveDesktopFile(localSrc);
  const indexPath = path.join(root, 'received', 'index.json');
  const savedIdx = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  const oldEntry = savedIdx.find((entry) => entry.id === extraFiles[1].id);
  oldEntry.timestamp = Date.now() - 48 * 3600 * 1000;
  fs.writeFileSync(indexPath, JSON.stringify(savedIdx, null, 2));
  const reloadedManager = load('src/main/file-manager.js', { electron: isolatedElectron }).createFileManager(root, policy);
  ipcMain.removeHandler('get-files');
  ipcMain.removeHandler('delete-files');
  ipcMain.removeHandler('preview-file');
  ipcMain.handle('get-files', () => reloadedManager.listFiles());
  ipcMain.handle('delete-files', (_event, ids) => reloadedManager.deleteFiles(ids));
  ipcMain.handle('preview-file', (_event, id) => {
    const file = reloadedManager.getFile(id);
    const info = file && require('../src/pwa/file-preview').profile(file);
    if (!info) throw new Error('Preview unavailable');
    return { bytes: fs.readFileSync(file.path), type: info.type };
  });

  desktop.setSize(820, 700);
  await desktop.reload();
  await desktop.webContents.executeJavaScript("document.querySelector('[data-tab=files]').click()");
  await eventually(desktop, "document.querySelectorAll('#filesList .file-item').length === 4");
  assert.equal(await desktop.webContents.executeJavaScript("document.querySelector('#quickExpiredCleanupBtn').hidden"), false);
  assert.equal(await desktop.webContents.executeJavaScript("document.querySelector('#quickExpiredCleanupBtn').textContent"), 'Expired (1)');

  // Filter by source = desktop
  await desktop.webContents.executeJavaScript("(() => { const el = document.querySelector('#fileSourceFilter'); el.value = 'desktop'; el.dispatchEvent(new Event('change')); })()");
  await eventually(desktop, "document.querySelectorAll('#filesList .file-item').length === 1 && document.querySelector('#filesList').textContent.includes('desktop-report.pdf')");

  // Reset filters, then filter by size > 1 MB
  await desktop.webContents.executeJavaScript("document.querySelector('#clearFileFiltersBtn').click()");
  await eventually(desktop, "document.querySelectorAll('#filesList .file-item').length === 4");
  await desktop.webContents.executeJavaScript("(() => { const el = document.querySelector('#fileSizeFilter'); el.value = 'gt-1mb'; el.dispatchEvent(new Event('change')); })()");
  await eventually(desktop, "document.querySelectorAll('#filesList .file-item').length === 1 && document.querySelector('#filesList').textContent.includes('holiday-photo.png')");

  // Reset filters and select 2 items via checkboxes, capture Light & Dark screenshots of the Files batch view + modal
  await desktop.webContents.executeJavaScript("document.querySelector('#clearFileFiltersBtn').click()");
  await eventually(desktop, "document.querySelectorAll('#filesList .file-item').length === 4");
  await desktop.webContents.executeJavaScript("(() => { const boxes = document.querySelectorAll('#filesList .file-select-checkbox'); boxes[0].click(); boxes[1].click(); })()");
  await eventually(desktop, "!document.querySelector('#batchDeleteFilesBtn').hidden && document.querySelector('#batchDeleteFilesBtn').textContent.includes('Delete Selected (2')");
  await new Promise((resolve) => setTimeout(resolve, 400));
  fs.writeFileSync(path.join(out, 'windows-files-batch-light.png'), (await desktop.webContents.capturePage()).toPNG());
  await desktop.webContents.executeJavaScript("document.documentElement.classList.add('dark-mode')");
  await new Promise((resolve) => setTimeout(resolve, 300));
  fs.writeFileSync(path.join(out, 'windows-files-batch-dark.png'), (await desktop.webContents.capturePage()).toPNG());
  await desktop.webContents.executeJavaScript("document.documentElement.classList.remove('dark-mode')");

  // Click one-click Expired chip -> filters to expired and selects it -> open confirmation modal & delete
  await desktop.webContents.executeJavaScript("document.querySelector('#quickExpiredCleanupBtn').click()");
  await eventually(desktop, "document.querySelectorAll('#filesList .file-item').length === 1 && document.querySelector('#batchDeleteFilesBtn').textContent.includes('Delete Selected (1')");
  await desktop.webContents.executeJavaScript("document.querySelector('#batchDeleteFilesBtn').click()");
  await eventually(desktop, "document.querySelector('#batchDeleteModal').open && document.querySelector('#batchDeleteFileList').textContent.includes('archive-old.zip')");
  await new Promise((resolve) => setTimeout(resolve, 300));
  fs.writeFileSync(path.join(out, 'windows-files-batch-modal.png'), (await desktop.webContents.capturePage()).toPNG());
  await desktop.webContents.executeJavaScript("document.querySelector('#batchDeleteConfirm').click()");
  await eventually(desktop, "!document.querySelector('#batchDeleteModal').open && document.querySelectorAll('#filesList .file-item').length === 0");
  assert.equal(reloadedManager.listFiles().length, 3);
  assert.equal(reloadedManager.listFiles().some((f) => f.id === extraFiles[1].id), false);

  // Reset filters and delete filtered desktop file via "Delete Filtered" without selecting checkboxes
  await desktop.webContents.executeJavaScript("document.querySelector('#filesEmptyResetBtn').click()");
  await eventually(desktop, "document.querySelectorAll('#filesList .file-item').length === 3");
  await desktop.webContents.executeJavaScript("(() => { const el = document.querySelector('#fileSourceFilter'); el.value = 'desktop'; el.dispatchEvent(new Event('change')); })()");
  await eventually(desktop, "!document.querySelector('#deleteMatchingFilesBtn').hidden && document.querySelector('#deleteMatchingFilesBtn').textContent.includes('Delete Filtered (1')");
  await desktop.webContents.executeJavaScript("document.querySelector('#deleteMatchingFilesBtn').click()");
  await eventually(desktop, "document.querySelector('#batchDeleteModal').open && document.querySelector('#batchDeleteFileList').textContent.includes('desktop-report.pdf')");
  await desktop.webContents.executeJavaScript("document.querySelector('#batchDeleteConfirm').click()");
  await eventually(desktop, "!document.querySelector('#batchDeleteModal').open");
  assert.equal(reloadedManager.listFiles().length, 2);
  assert.equal(reloadedManager.listFiles().some((f) => f.id === desktopSample.id), false);
  assert.equal(fs.existsSync(localSrc), true, 'original Windows source file must remain untouched');

  assert.deepEqual(errors, []);
  console.log('PASS: native pixel change detection and PNG decoding, phone text/image acknowledgements, full-resolution Copy, pause/resume, reload hydration, desktop preload and Copy, pairing, re-pairing without duplicates, remote-access blocking, reenabling, device revocation, and batch file filtering/deletion.');
}).then(() => finish(0), (err) => { console.error(err); finish(1); });

function finish(code) {
  if (phone) phone.destroy(); if (desktop) desktop.destroy();
  monitor.stopMonitoring(); monitor.clearHistory();
  if (server) {
    for (const client of server.wss.clients) client.terminate();
    server.wss.close(); server.httpsServer.close();
  }
  // Electron may hold its cache files until exit; retain this uniquely named
  // temporary directory rather than forcing deletion of live files.
  app.exit(code);
}
