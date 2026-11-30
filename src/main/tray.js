'use strict';

const crypto = require('crypto');
const path = require('path');
const proc = require('process');
const { Tray, Menu, nativeImage, app } = require('electron');

// ── Module state ────────────────────────────────────────────────────────────────
let tray = null;
let trayMainWindow = null;
let isPaused = false;
let pauseToggleCallbacks = [];
let networkControls = null;

function trayGuid(execPath = proc.execPath, platform = proc.platform) {
  // Windows permanently binds a tray GUID to the exact executable path that first registered it.
  // Derive a deterministic UUID per executable path so dev, unpacked, and installed builds never collide.
  const normalized = platform === 'win32'
    ? path.win32.resolve(execPath).toLowerCase()
    : path.resolve(execPath);
  const bytes = crypto.createHash('sha256').update(`quickclip-tray:v2:${normalized}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function hasTray() {
  return Boolean(tray && !tray.isDestroyed());
}

function showWindow(mainWindow) {
  if (!mainWindow || mainWindow.isDestroyed?.()) return;
  if (mainWindow.isMinimized?.()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function destroyTray() {
  if (tray && !tray.isDestroyed()) tray.destroy();
  tray = null;
}

function setPaused(paused) {
  isPaused = Boolean(paused);
  if (tray && !tray.isDestroyed()) _rebuildMenu(trayMainWindow);
}

// ── createTray ──────────────────────────────────────────────────────────────────
/**
 * Creates the system-tray icon, context menu, and click behaviour.
 *
 * @param {Electron.BrowserWindow} mainWindow
 * @param {string} iconPath – Path to the tray icon image (e.g. assets/tray-icon.jpg)
 * @returns {Electron.Tray}
 */
function createTray(mainWindow, iconPath, network = null) {
  // Recreating the tray must not abandon an existing native icon.
  destroyTray();
  trayMainWindow = mainWindow;
  app.removeListener('before-quit', destroyTray);
  app.once('before-quit', destroyTray);
  networkControls = network;
  try {
    let icon;
    try {
      icon = nativeImage.createFromPath(iconPath);
      if (icon.isEmpty()) {
        throw new Error('Icon file is empty or not found');
      }
    } catch (_err) {
      // Fallback: create a tiny 16×16 blue square icon
      console.warn('[Tray] Icon not found at', iconPath, '— using fallback icon');
      const size = 16;
      const channels = 4; // RGBA
      const buf = Buffer.alloc(size * size * channels);
      for (let i = 0; i < size * size; i++) {
        buf[i * channels + 0] = 0x33;  // R
        buf[i * channels + 1] = 0x99;  // G
        buf[i * channels + 2] = 0xff;  // B
        buf[i * channels + 3] = 0xff;  // A
      }
      icon = nativeImage.createFromBuffer(buf, { width: size, height: size });
    }

    // Portable builds extract to a fresh temp path each launch; omit the GUID there so
    // Windows does not accumulate stale per-launch GUID entries.
    tray = proc.env.PORTABLE_EXECUTABLE_FILE ? new Tray(icon) : new Tray(icon, trayGuid());
    tray.setToolTip('QuickClip - No devices');

    // Build context menu
    _rebuildMenu(mainWindow);
    // Refresh addresses each time the native menu opens.
    tray.on('right-click', () => _rebuildMenu(mainWindow));

    // Click on tray → toggle main window visibility
    tray.on('click', () => {
      if (!mainWindow || mainWindow.isDestroyed?.()) return;
      if (mainWindow.isVisible() && !mainWindow.isMinimized?.()) {
        mainWindow.hide();
      } else {
        showWindow(mainWindow);
      }
    });

    console.log('[Tray] System tray created');
    return tray;
  } catch (err) {
    destroyTray();
    console.error('[Tray] Failed to create tray:', err.message);
    return null;
  }
}

// ── _rebuildMenu (private) ──────────────────────────────────────────────────────
function _rebuildMenu(mainWindow) {
  if (!tray) return;

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Show QuickClip',
      click: () => showWindow(mainWindow),
    },
    { type: 'separator' },
    {
      label: isPaused ? 'Resume Sync' : 'Pause Sync',
      click: () => {
        isPaused = !isPaused;
        _rebuildMenu(mainWindow);           // Refresh the label
        pauseToggleCallbacks.forEach((cb) => {
          try { cb(isPaused); } catch (e) { console.error('[Tray] Pause toggle callback error:', e.message); }
        });
      },
    },
    { type: 'separator' },
    ...(networkControls ? [{ label: 'Network Interface', submenu: networkMenu() }, { type: 'separator' }] : []),
    {
      label: 'Quit',
      click: () => {
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
}

function networkMenu() {
  const { candidates, preferred, activeIP } = networkControls.getState();
  const selected = candidates.find((entry) => entry.name === preferred?.name && entry.address === preferred?.address)
    || candidates.find((entry) => entry.name === preferred?.name);
  return [
    { label: `Current address: ${activeIP}`, enabled: false },
    { label: 'Changing restarts QuickClip; finish transfers first', enabled: false },
    { type: 'separator' },
    { label: 'Automatic', type: 'radio', checked: !preferred, click: () => networkControls.select(null) },
    ...candidates.map((entry) => ({
      label: `${entry.name.replace(/&/g, '&&')} (${entry.address})`, type: 'radio', checked: entry === selected,
      click: () => networkControls.select({ name: entry.name, address: entry.address }),
    })),
    ...(preferred && !selected ? [{ label: `${preferred.name.replace(/&/g, '&&')} (unavailable; using automatic)`, type: 'radio', checked: true, enabled: false }] : []),
  ];
}

// ── updateTooltip ───────────────────────────────────────────────────────────────
/**
 * Update the tray tooltip text.
 * @param {string} text
 */
function updateTooltip(text) {
  if (tray && !tray.isDestroyed()) {
    try {
      tray.setToolTip(text);
    } catch (err) {
      console.error('[Tray] Failed to update tooltip:', err.message);
    }
  }
}

// ── showBalloon ─────────────────────────────────────────────────────────────────
/**
 * Display a balloon / toast notification from the tray.
 * @param {string} title
 * @param {string} content
 */
function showBalloon(title, content) {
  if (tray && !tray.isDestroyed()) {
    try {
      tray.displayBalloon({
        title,
        content,
        iconType: 'info',
      });
    } catch (err) {
      console.error('[Tray] Failed to show balloon:', err.message);
    }
  }
}

// ── onPauseToggle ───────────────────────────────────────────────────────────────
/**
 * Register a callback that fires whenever the user toggles Pause / Resume Sync.
 * @param {(paused: boolean) => void} callback
 */
function onPauseToggle(callback) {
  if (typeof callback === 'function') {
    pauseToggleCallbacks.push(callback);
  }
}

// ── Exports ─────────────────────────────────────────────────────────────────────
module.exports = {
  createTray,
  hasTray,
  setPaused,
  trayGuid,
  updateTooltip,
  showBalloon,
  onPauseToggle,
};
