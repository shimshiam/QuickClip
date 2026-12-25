'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

/**
 * QuickClip – Secure IPC Bridge (preload)
 *
 * Exposes a controlled API surface to the renderer process via
 * `window.quickclip`.  Every call either uses `ipcRenderer.invoke` (returning
 * a Promise) or `ipcRenderer.on` (returning a cleanup function).
 */
contextBridge.exposeInMainWorld('quickclip', {
  // ── Request / Response (Promise-based) ──────────────────────────────────────

  /** Fetch QR-code data-URL for device pairing; useIP encodes the address instead of the PC's name. */
  getQRCode: (useIP) => ipcRenderer.invoke('get-qr-code', useIP),
  getTrustedDevices: () => ipcRenderer.invoke('get-trusted-devices'),
  setDevicePermissions: (id, patch) => ipcRenderer.invoke('set-device-permissions', id, patch),
  revokeDevice: (id) => ipcRenderer.invoke('revoke-device', id),
  disconnectAll: () => ipcRenderer.invoke('disconnect-all'),
  deleteFile: (id) => ipcRenderer.invoke('delete-file', id),
  deleteFiles: (ids) => ipcRenderer.invoke('delete-files', ids),

  /** Fetch current server / connection status. */
  getStatus: () => ipcRenderer.invoke('get-status'),

  /** Fetch clipboard history array. */
  getHistory: () => ipcRenderer.invoke('get-history'),
  copyHistoryItem: (id) => ipcRenderer.invoke('copy-history-item', id),

  /** Clear all clipboard history. */
  clearHistory: () => ipcRenderer.invoke('clear-history'),

  /** Fetch persisted settings object. */
  getSettings: () => ipcRenderer.invoke('get-settings'),

  /** Persist updated settings object. */
  updateSettings: (settings) => ipcRenderer.invoke('update-settings', settings),

  /** Open the system file explorer at the given path. */
  showInExplorer: (filePath) => ipcRenderer.invoke('show-in-explorer', filePath),

  /** Fetch received files array. */
  previewFile: (id) => ipcRenderer.invoke('preview-file', id),
  getFiles: () => ipcRenderer.invoke('get-files'),

  /** Open a file by ID or path. */
  openFile: (pathOrId) => ipcRenderer.invoke('open-file', pathOrId),

  /** Get connection details (ip, port, token). */
  getServerInfo: () => ipcRenderer.invoke('get-server-info'),

  /** Trigger CA certificate download / save dialog. */
  downloadCACert: () => ipcRenderer.invoke('download-ca-cert'),

  /** Open file dialog to select local PC files and share them with mobile devices. */
  selectAndSendFiles: () => ipcRenderer.invoke('select-and-send-files'),

  /** Share files dropped onto the desktop window. */
  shareDroppedFiles: (files) => {
    const paths = Array.from(files || [])
      .map((file) => {
        try { return webUtils?.getPathForFile ? webUtils.getPathForFile(file) : file?.path || ''; }
        catch (_) { return ''; }
      })
      .filter(Boolean);
    return ipcRenderer.invoke('share-file-paths', paths);
  },

  /** Read and toggle sync pause state (synced with system tray). */
  getSyncPaused: () => ipcRenderer.invoke('get-sync-paused'),
  setSyncPaused: (paused) => ipcRenderer.invoke('set-sync-paused', Boolean(paused)),

  /** Query shared-storage usage and quota. */
  getStorageUsage: () => ipcRenderer.invoke('get-storage-usage'),

  /** List local network adapters and override the selected adapter. */
  getNetworkInterfaces: () => ipcRenderer.invoke('get-network-interfaces'),
  selectNetworkInterface: (preferred) => ipcRenderer.invoke('select-network-interface', preferred),

  // ── Event Subscriptions (callback-based) ────────────────────────────────────

  onSyncPauseChange: (callback) => {
    const handler = (_event, paused) => callback(Boolean(paused));
    ipcRenderer.on('sync-pause-change', handler);
    return () => ipcRenderer.removeListener('sync-pause-change', handler);
  },

  /** The server moved; `moved` is true when phones need the new address. */
  onNetworkChange: (callback) => {
    const handler = (_event, moved) => callback(Boolean(moved));
    ipcRenderer.on('network-change', handler);
    return () => ipcRenderer.removeListener('network-change', handler);
  },

  /**
   * Subscribe to clipboard changes pushed from the main process.
   * @param {(data: object) => void} callback
   * @returns {() => void} Cleanup function that removes the listener.
   */
  onClipboardChange: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('clipboard-change', handler);
    return () => ipcRenderer.removeListener('clipboard-change', handler);
  },

  /**
   * Subscribe to device-connect events.
   * @param {(data: object) => void} callback
   * @returns {() => void} Cleanup function that removes the listener.
   */
  onDeviceConnect: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('device-connect', handler);
    return () => ipcRenderer.removeListener('device-connect', handler);
  },

  /**
   * Subscribe to device-disconnect events.
   * @param {(data: object) => void} callback
   * @returns {() => void} Cleanup function that removes the listener.
   */
  onDeviceDisconnect: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('device-disconnect', handler);
    return () => ipcRenderer.removeListener('device-disconnect', handler);
  },

  /**
   * Subscribe to file-received events.
   * @param {(data: object) => void} callback
   * @returns {() => void} Cleanup function that removes the listener.
   */
  onFileReceived: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('file-received', handler);
    return () => ipcRenderer.removeListener('file-received', handler);
  },
});
