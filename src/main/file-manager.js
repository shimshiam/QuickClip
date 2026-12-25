'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { shell } = require('electron');
const { atomicJSON } = require('./storage');
const { createPolicy } = require('./settings');
const os = require('os');
const { assertSafeFile, canOpenDirectly } = require('./file-safety');

/**
 * QuickClip – File Storage Manager
 *
 * Manages received files in `<dataDir>/received/` and maintains a JSON index
 * for quick lookups.
 */

/**
 * Create a new file-manager instance.
 *
 * @param {string} dataDir – Absolute path to the application data directory
 * @returns {{ saveFile, getFile, listFiles, deleteFile, openFile, revealFile }}
 */
function createFileManager(dataDir, policy = createPolicy()) {
  const receivedDir = path.join(dataDir, 'received');
  const indexPath   = path.join(receivedDir, 'index.json');

  // Ensure the target directory exists
  try {
    fs.mkdirSync(receivedDir, { recursive: true });
  } catch (err) {
    console.error('[FileManager] Failed to create received directory:', err.message);
  }

  // ── Index persistence ─────────────────────────────────────────────────────

  /**
   * Load the file index from disk.
   * @returns {Array<{ id: string, name: string, path: string, size: number, timestamp: number }>}
   */
  function loadIndex() {
    try {
      if (fs.existsSync(indexPath)) {
        const raw = fs.readFileSync(indexPath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
        console.error('[FileManager] Invalid index format; expected an array');
      }
    } catch (err) {
      console.error('[FileManager] Failed to load index:', err.message);
    }
    return recoverIndex();
  }

  // Saved files are named `<id>_<name>`, so a missing or damaged index can be rebuilt
  // from the folder. Otherwise they would fill the quota with no way to delete them.
  function recoverIndex() {
    try {
      const entries = [];
      for (const item of fs.readdirSync(receivedDir, { withFileTypes: true })) {
        const match = item.isFile() && /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})_(.+)$/.exec(item.name);
        if (!match) continue;
        const filePath = path.join(receivedDir, item.name);
        const stat = fs.statSync(filePath);
        // Copies keep the source's modified time, so creation time is when QuickClip saved it.
        // The origin is unknown: treat it as a phone file, which gets the stricter handling.
        entries.push({ id: match[1], name: match[2], path: filePath, size: stat.size, timestamp: stat.birthtimeMs, origin: 'device' });
      }
      if (entries.length) console.log(`[FileManager] Recovered ${entries.length} saved file(s) from disk`);
      return entries.sort((a, b) => a.timestamp - b.timestamp);
    } catch (err) {
      console.error('[FileManager] Failed to recover saved files:', err.message);
      return [];
    }
  }

  /**
   * Save the file index to disk.
   * @param {object[]} index
   */
  function saveIndex(index) {
    try {
      atomicJSON(indexPath, index);
    } catch (err) {
      console.error('[FileManager] Failed to save index:', err.message);
      throw err;
    }
  }

  let index = loadIndex();

  // Files that arrive from a phone get Mark-of-the-Web (Internet zone), so Windows
  // treats them like downloads: SmartScreen, Office Protected View and macro
  // blocking apply however they are opened. Without it, they look locally made.
  function markOfTheWeb(filePath) {
    if (os.platform() !== 'win32') return true;
    try {
      fs.writeFileSync(`${filePath}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n');
      return true;
    } catch (err) {
      console.error('[FileManager] Could not add Mark-of-the-Web:', err.message);
      return false;
    }
  }
  // Entries saved before origins were recorded may have come from a phone.
  for (const entry of index) {
    if (entry && entry.origin !== 'desktop' && isSafePath(entry.path) && fs.existsSync(entry.path)) markOfTheWeb(entry.path);
  }

  function publish(entry) {
    const nextIndex = [...index, entry];
    try { saveIndex(nextIndex); }
    catch (err) {
      // Do not leave an unlisted copy consuming quota after a failed commit.
      try { fs.unlinkSync(entry.path); } catch (_) { /* preserve the original error */ }
      throw err;
    }
    index = nextIndex;
  }

  // ── Helpers & Path Validation ─────────────────────────────────────────────

  /**
   * Sanitize filename to prevent path traversal and reserved Windows names.
   * @param {string} originalName
   * @returns {string}
   */
  function sanitizeFileName(originalName) {
    let name = path.basename(originalName || 'unnamed_file');
    // Strip null bytes and dangerous control/special characters
    name = name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_');
    // Prevent leading dots or trailing spaces/dots
    name = name.replace(/^[.]+/, '_').replace(/[. ]+$/, '');
    if (!name) name = 'unnamed_file';
    // Check against Windows reserved device names (CON, PRN, AUX, NUL, COM1..9, LPT1..9)
    const baseWithoutExt = name.split('.')[0].toUpperCase();
    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(baseWithoutExt)) {
      name = `_${name}`;
    }
    // Keep saved path well under Windows MAX_PATH (260) even with UUID prefix and :Zone.Identifier.
    const MAX_SAVED_NAME = 120;
    if (name.length > MAX_SAVED_NAME) {
      const ext = path.extname(name);
      const safeExt = ext.length <= 20 ? ext : '';
      const stem = name.slice(0, MAX_SAVED_NAME - safeExt.length).replace(/[. ]+$/, '') || 'file';
      name = stem + safeExt;
    }
    return name;
  }

  /**
   * Verify that a file path is safely confined within receivedDir.
   * @param {string} filePath
   * @returns {boolean}
   */
  function isSafePath(filePath) {
    if (!filePath) return false;
    const resolved = path.resolve(filePath);
    const targetDir = path.resolve(receivedDir);
    return resolved.startsWith(targetDir + path.sep);
  }

  let reservedBytes = 0;
  let usage = null; // { used, free } from the last folder scan
  function scanUsage() {
    let used = 0;
    for (const directory of [receivedDir, path.join(dataDir, 'tmp'), path.join(dataDir, 'clipboard-images')]) {
      if (!fs.existsSync(directory)) continue;
      for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
        if (!item.isFile()) continue;
        try { used += fs.statSync(path.join(directory, item.name)).size; }
        catch (err) { if (err.code !== 'ENOENT') throw err; }
      }
    }
    const disk = fs.statfsSync(receivedDir);
    return { used, free: disk.bavail * disk.bsize };
  }
  function assertCapacity(bytes = 0, rescan = true) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('Invalid file size');
    if (rescan || !usage) usage = scanUsage();
    if (usage.used + reservedBytes + bytes > policy.get().storageQuotaMB * 1024 * 1024) throw new Error('Shared storage quota reached; delete saved files on Windows');
    if (usage.free < reservedBytes + bytes + 256 * 1024 * 1024) throw new Error('Not enough free disk space; keep at least 256 MB free');
  }
  // Called for every upload chunk. Rescanning the folders each time blocked the main
  // process for seconds per upload, so chunks update the last scan, which is redone
  // when an upload starts and when a file is saved.
  // shortcut: free space is not re-read mid-upload, so another app filling the disk shows up as a write error; re-read it every few MB if that matters.
  function reserveCapacity(bytes) {
    assertCapacity(bytes, false); reservedBytes += bytes;
    const snapshot = usage;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      reservedBytes -= bytes;
      // A deletion invalidates the scan. A newer scan may already include this
      // write. In either case let the next reservation read the current total.
      if (usage !== snapshot) {
        usage = null;
        return;
      }
      usage.used += bytes;
      usage.free -= bytes;
    };
  }
  function getStorageUsage() {
    usage = scanUsage();
    return {
      usedBytes: usage.used + reservedBytes,
      quotaBytes: policy.get().storageQuotaMB * 1024 * 1024,
      freeBytes: usage.free,
    };
  }
  function isShared(entry) {
    return Number.isFinite(entry.timestamp) && entry.timestamp + policy.get().fileTtlHours * 3600000 > Date.now();
  }
  function sharedFile(id) {
    const entry = index.find((entry) => entry.id === id);
    return entry && isShared(entry) ? getFile(id) : null;
  }

  // ── Public methods ────────────────────────────────────────────────────────

  /**
   * Save an incoming file buffer to the received directory.
   *
   * @param {Buffer} buffer       – Raw file content
   * @param {string} originalName – Original filename from the sender
   * @returns {{ id: string, name: string, path: string, size: number }}
   */
  function saveFile(buffer, originalName) {
    assertSafeFile(originalName);
    const safeName = sanitizeFileName(originalName);
    assertSafeFile(safeName);
    assertCapacity(buffer.length);
    const id = crypto.randomUUID();
    const fileName = `${id}_${safeName}`;
    const fullPath = path.join(receivedDir, fileName);

    try {
      fs.writeFileSync(fullPath, buffer);
    } catch (err) {
      console.error('[FileManager] Failed to write file:', err.message);
      throw err;
    }
    markOfTheWeb(fullPath);

    const entry = {
      id,
      name: safeName,
      path: fullPath,
      size: buffer.length,
      timestamp: Date.now(),
      origin: 'device',
    };

    publish(entry);

    console.log(`[FileManager] Saved file: ${safeName} (${buffer.length} bytes)`);
    return { id, name: safeName, path: fullPath, size: buffer.length };
  }

  /**
   * Save a file moved from a temporary path (for diskStorage streaming).
   *
   * @param {string} tmpPath        – Path to the temporary uploaded file
   * @param {string} originalName – Original filename from the sender
   * @param {number} size         – File size in bytes
   * @returns {{ id: string, name: string, path: string, size: number }}
   */
  function saveFileFromPath(tmpPath, originalName, size = 0) {
    assertSafeFile(originalName);
    const safeName = sanitizeFileName(originalName);
    assertSafeFile(safeName);
    assertCapacity();
    const id = crypto.randomUUID();
    const fileName = `${id}_${safeName}`;
    const fullPath = path.join(receivedDir, fileName);

    try {
      try {
        fs.renameSync(tmpPath, fullPath);
      } catch (renameErr) {
        // Fallback if tmpPath is on a different filesystem partition
        if (renameErr.code === 'EXDEV') {
          fs.copyFileSync(tmpPath, fullPath);
          fs.unlinkSync(tmpPath);
        } else {
          throw renameErr;
        }
      }
    } catch (err) {
      console.error('[FileManager] Failed to move file from tmp:', err.message);
      throw err;
    }
    markOfTheWeb(fullPath);

    let actualSize = size;
    try {
      if (!actualSize) actualSize = fs.statSync(fullPath).size;
    } catch (_) { /* ok */ }

    const entry = {
      id,
      name: safeName,
      path: fullPath,
      size: actualSize,
      timestamp: Date.now(),
      origin: 'device',
    };

    publish(entry);

    console.log(`[FileManager] Saved file from path: ${safeName} (${actualSize} bytes)`);
    return { id, name: safeName, path: fullPath, size: actualSize };
  }

  /**
   * Copy and index an existing local PC file (shared from Desktop to mobile).
   *
   * @param {string} sourcePath – Absolute path to the local file on Windows
   * @returns {{ id: string, name: string, path: string, size: number }}
   */
  function saveDesktopFile(sourcePath) {
    if (!sourcePath || typeof sourcePath !== 'string') {
      throw new Error('Invalid file path');
    }
    const originalName = path.basename(sourcePath);
    assertSafeFile(originalName);
    const safeName = sanitizeFileName(originalName);
    assertSafeFile(safeName);
    const source = fs.statSync(sourcePath);
    if (!source.isFile()) throw new Error('Choose individual files. Folders cannot be shared.');
    assertCapacity(source.size);
    const id = crypto.randomUUID();
    const fileName = `${id}_${safeName}`;
    const fullPath = path.join(receivedDir, fileName);

    try {
      fs.copyFileSync(sourcePath, fullPath);
    } catch (err) {
      console.error('[FileManager] Failed to copy desktop file:', err.message);
      throw err;
    }

    let actualSize = 0;
    try {
      actualSize = fs.statSync(fullPath).size;
    } catch (_) { /* ok */ }

    const entry = {
      id,
      name: safeName,
      path: fullPath,
      size: actualSize,
      timestamp: Date.now(),
      origin: 'desktop',
    };

    publish(entry);

    console.log(`[FileManager] Saved desktop file: ${safeName} (${actualSize} bytes)`);
    return { id, name: safeName, path: fullPath, size: actualSize };
  }

  /**
   * Look up a file by its ID.
   *
   * @param {string} id
   * @returns {{ name: string, path: string, size: number } | null}
   */
  function getFile(id) {
    const entry = index.find((e) => e.id === id);
    if (!entry || !isSafePath(entry.path) || !fs.existsSync(entry.path)) return null;
    return { name: entry.name, path: entry.path, size: entry.size };
  }

  /**
   * List all stored files.
   * @returns {object[]}
   */
  function listFiles() {
    return index.map((entry) => ({
      ...entry,
      available: isSafePath(entry.path) && fs.existsSync(entry.path),
      expired: !isShared(entry),
    }));
  }

  /**
   * Delete a file from disk and remove its index entry.
   * @param {string} id
   * @returns {boolean} true if deleted, false if not found
   */
  function deleteFile(id) {
    const entryIdx = index.findIndex((e) => e.id === id);
    if (entryIdx === -1) return false;

    const entry = index[entryIdx];
    if (isSafePath(entry.path)) {
      try {
        if (fs.existsSync(entry.path)) {
          fs.unlinkSync(entry.path);
        }
      } catch (err) {
        console.error('[FileManager] Failed to delete file from disk:', err.message);
        throw err;
      }
    } else {
      console.warn('[FileManager] Refusing to delete path outside receivedDir:', entry.path);
    }

    const nextIndex = index.filter((_, i) => i !== entryIdx);
    saveIndex(nextIndex);
    index = nextIndex;
    usage = null;
    console.log(`[FileManager] Deleted file: ${entry.name}`);
    return true;
  }

  /**
   * Batch-delete multiple files from disk and persist the updated index once.
   * Files that fail to unlink (for example, open in another app) stay listed
   * for retry while every other requested copy is removed.
   *
   * @param {string[]} ids
   * @returns {{ deleted: string[], deletedCount: number, freedBytes: number, failed: Array<{ id: string, name: string, error: string }> }}
   */
  function deleteFiles(ids) {
    if (!Array.isArray(ids)) throw new Error('Invalid file ID list');
    const requested = new Set(ids.filter((id) => typeof id === 'string' && id.length > 0));
    if (requested.size === 0) return { deleted: [], deletedCount: 0, freedBytes: 0, failed: [] };

    const deleted = [];
    const deletedSet = new Set();
    const failed = [];
    let freedBytes = 0;

    for (const entry of index) {
      if (!requested.has(entry.id)) continue;
      if (isSafePath(entry.path)) {
        try {
          if (fs.existsSync(entry.path)) {
            fs.unlinkSync(entry.path);
          }
        } catch (err) {
          if (err.code !== 'ENOENT') {
            console.error('[FileManager] Failed to delete file from disk:', entry.name, err.message);
            failed.push({ id: entry.id, name: entry.name, error: err.message });
            continue;
          }
        }
      } else {
        console.warn('[FileManager] Refusing to delete path outside receivedDir:', entry.path);
      }
      deleted.push(entry.id);
      deletedSet.add(entry.id);
      freedBytes += Number(entry.size) || 0;
    }

    if (deletedSet.size > 0) {
      const nextIndex = index.filter((entry) => !deletedSet.has(entry.id));
      saveIndex(nextIndex);
      index = nextIndex;
      usage = null;
      console.log(`[FileManager] Batch deleted ${deleted.length} file(s) (${freedBytes} bytes)`);
    }

    return { deleted, deletedCount: deleted.length, freedBytes, failed };
  }

  /**
   * Open a file with the system's default application. Types outside the
   * direct-open allowlist are revealed in Explorer instead.
   * @param {string} id
   * @returns {Promise<'opened'|'revealed'|undefined>}
   */
  async function openFile(id) {
    const entry = index.find((e) => e.id === id);
    if (!entry || !isSafePath(entry.path)) {
      console.warn('[FileManager] openFile: not found or unsafe path', id);
      return;
    }
    try {
      const diskName = path.basename(entry.path);
      assertSafeFile(entry.name);
      assertSafeFile(diskName);
      // Writing a stream to a missing path would recreate it as an empty file.
      if (!fs.existsSync(entry.path)) throw new Error('File is no longer available');
      const marked = entry.origin === 'desktop' || markOfTheWeb(entry.path);
      if (!marked || !canOpenDirectly(entry.name) || !canOpenDirectly(diskName)) {
        shell.showItemInFolder(entry.path);
        return 'revealed';
      }
      const error = await shell.openPath(entry.path);
      if (error) throw new Error(error);
      return 'opened';
    } catch (err) {
      console.error('[FileManager] Failed to open file:', err.message);
      throw err;
    }
  }

  /**
   * Reveal a file in the system file explorer.
   * @param {string} id
   */
  function revealFile(id) {
    const entry = index.find((e) => e.id === id);
    if (!entry || !isSafePath(entry.path)) {
      console.warn('[FileManager] revealFile: not found or unsafe path', id);
      return;
    }
    try {
      shell.showItemInFolder(entry.path);
    } catch (err) {
      console.error('[FileManager] Failed to reveal file:', err.message);
    }
  }

  // ── Return public interface ───────────────────────────────────────────────
  return {
    assertCapacity,
    reserveCapacity,
    getStorageUsage,
    sharedFile,
    listSharedFiles: () => listFiles().filter(isShared),
    saveFile,
    saveFileFromPath,
    saveDesktopFile,
    getFile,
    listFiles,
    deleteFile,
    deleteFiles,
    openFile,
    revealFile,
  };
}

// ── Exports ─────────────────────────────────────────────────────────────────────
module.exports = {
  createFileManager,
};
