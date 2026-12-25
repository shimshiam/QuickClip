'use strict';

const { clipboard, ClipboardItem, nativeImage } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createPolicy } = require('./settings');
const { imageSize } = require('./image-size');
const { createSerialQueue } = require('./serial-queue');

let policy = createPolicy();
let imageDir;
let history = [];
let timer;
let polling = false;
// null means "not seen yet": the next poll remembers the content without sending it.
let lastText = null;
let lastImage = null;
let decoded = {};
// Polls, phone writes and history copies all await the clipboard. One at a time, so
// a poll never sees a half-finished phone write and sends it back.
const exclusive = createSerialQueue();
const callbacks = [];
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const MAX_IMAGE_PIXELS = 40000000;

function imageFingerprint(img) {
  const { width, height } = img.getSize();
  // Hash raw pixels without encoding PNG; do not retain the bitmap copy.
  return `${width}x${height}:${hash(img.toBitmap())}`;
}

// Password managers (KeePass, 1Password, Bitwarden, ...) tag secrets with these
// registered Windows clipboard formats so clipboard history, cloud sync and
// monitors skip them. QuickClip honours the same opt-outs before syncing.
const EXCLUDE_FORMATS = ['ExcludeClipboardContentFromMonitorProcessing', 'Clipboard Viewer Ignore'];
const OPT_OUT_FORMATS = ['CanIncludeInClipboardHistory', 'CanUploadToCloudClipboard']; // DWORD 0 = do not share
// While another app has the clipboard open, Electron lists its formats without the
// markers and reports no error. It only does so after five tries 5 ms apart, so an
// answer this slow (normally about 1 ms) does not prove that there is no marker.
const LOCKED_CLIPBOARD_MS = 15;

async function readType(item, type) {
  return Buffer.from(await (await item.getType(type)).arrayBuffer());
}

// Throws if the markers cannot be read. The poll then sends nothing and tries again.
async function isPrivateClipboard() {
  const started = performance.now();
  const [item] = await clipboard.read();
  if (performance.now() - started >= LOCKED_CLIPBOARD_MS) throw new Error('The clipboard is in use by another app');
  // Windows format names are case-insensitive and keep the case of whichever app registered them first.
  const find = (format) => item.types.find((type) => type.toLowerCase() === `electron application/osclipboard;format="${format.toLowerCase()}"`);
  if (EXCLUDE_FORMATS.some(find)) return true;
  for (const type of OPT_OUT_FORMATS.map(find).filter(Boolean)) {
    const value = await readType(item, type);
    // Fail closed on short/truncated opt-out values rather than treating them as public.
    if (value.length < 4 || value.readUInt32LE(0) === 0) return true;
  }
  return false;
}

async function readPNG() {
  const [item] = await clipboard.read();
  return item.types.includes('image/png') ? readType(item, 'image/png') : Buffer.alloc(0);
}

async function readImageState() {
  if (!policy.allows('image')) return { fingerprint: null };
  const png = await readPNG();
  if (!png.length) return { fingerprint: '' };
  const { width, height } = imageSize(png);
  if (!width || !height || width * height > MAX_IMAGE_PIXELS) return { fingerprint: 'oversized' };
  // Decode only when the bytes change, not on every poll while an image stays copied.
  const pngHash = hash(png);
  if (decoded.pngHash !== pngHash) decoded = { pngHash, fingerprint: imageFingerprint(nativeImage.createFromBuffer(png)) };
  return { png, fingerprint: decoded.fingerprint };
}

function configure({ dataDir, syncPolicy }) {
  policy = syncPolicy;
  imageDir = path.join(dataDir, 'clipboard-images');
  fs.mkdirSync(imageDir, { recursive: true, mode: 0o700 });
  // History is session-only. Only app-generated orphan images are removed.
  for (const name of fs.readdirSync(imageDir)) {
    if (/^[0-9a-f-]{36}\.png$/.test(name)) fs.unlinkSync(path.join(imageDir, name));
  }
}

function assertClipboardImageSpace(bytes) {
  const rootDir = path.dirname(imageDir);
  let used = 0;
  for (const sub of ['received', 'tmp', 'clipboard-images']) {
    const dir = path.join(rootDir, sub);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      try { used += fs.statSync(path.join(dir, entry.name)).size; }
      catch (err) { if (err.code !== 'ENOENT') throw err; }
    }
  }
  if (used + bytes > policy.get().storageQuotaMB * 1024 * 1024) {
    throw new Error('Shared storage quota reached; clear history or delete saved files on Windows');
  }
  if (typeof fs.statfsSync === 'function') {
    const disk = fs.statfsSync(imageDir);
    if (disk.bavail * disk.bsize < bytes + 256 * 1024 * 1024) {
      throw new Error('Not enough free disk space; keep at least 256 MB free');
    }
  }
}

function getImagePath(id) {
  expireHistory();
  if (!history.some((item) => item.id === id && item.type === 'image')) return null;
  return path.join(imageDir, `${id}.png`);
}

function removeImages(items) {
  for (const item of items) if (item.type === 'image') {
    try { fs.unlinkSync(path.join(imageDir, `${item.id}.png`)); }
    catch (err) { if (err.code !== 'ENOENT') console.error('[Clipboard] Image cleanup failed:', err.message); }
  }
}

function expireHistory() {
  const cutoff = Date.now() - policy.get().clipboardTtlMinutes * 60000;
  removeImages(history.filter((item) => item.timestamp <= cutoff));
  history = history.filter((item) => item.timestamp > cutoff);
}
function trimHistory() { expireHistory(); removeImages(history.splice(policy.get().maxHistory)); }
function clearHistory() { removeImages(history); history = []; }
function getHistory() { expireHistory(); return history.map((item) => ({ ...item })); }
function notify(item) { for (const cb of callbacks) { try { cb(item); } catch (err) { console.error(err.message); } } }

function record(type, value, source, img) {
  const item = { id: crypto.randomUUID(), type, source, timestamp: Date.now() };
  if (type === 'text') item.content = value;
  else {
    if (!imageDir) throw new Error('Clipboard storage is not ready');
    expireHistory();
    assertClipboardImageSpace(value.length);
    const size = img.getSize();
    const scale = Math.min(1, 100 / Math.max(size.width, size.height));
    const thumbnail = img.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) });
    item.thumbnail = thumbnail.toDataURL();
    item.size = value.length;
    fs.writeFileSync(path.join(imageDir, `${item.id}.png`), value, { mode: 0o600 });
  }
  history.unshift(item);
  trimHistory();
  return item;
}

function validateImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > policy.get().maxImageBytes) throw new Error('Image exceeds the clipboard size limit');
  const dimensions = imageSize(buffer);
  if (!dimensions.width || !dimensions.height || dimensions.width * dimensions.height > MAX_IMAGE_PIXELS) throw new Error('Image dimensions exceed 40 megapixels');
  const img = nativeImage.createFromBuffer(buffer);
  if (img.isEmpty()) throw new Error('The received image could not be decoded');
  const { width, height } = img.getSize();
  if (width * height > MAX_IMAGE_PIXELS) throw new Error('Image dimensions exceed 40 megapixels');
  const png = img.toPNG();
  if (png.length > policy.get().maxImageBytes) throw new Error('Decoded image exceeds the clipboard size limit');
  return { img, png };
}

async function checkClipboard(run) {
  // Read the clipboard between two privacy checks, then re-read the text. If the
  // clipboard changed while it was being read (e.g. a secret replaced before its
  // markers were checked), nothing is sent; the next poll sees a stable state.
  const privateBefore = await isPrivateClipboard();
  const text = await clipboard.readText();
  const textHash = text ? hash(text) : '';
  const imageState = await readImageState();
  const privateAfter = await isPrivateClipboard();
  const textAfter = await clipboard.readText();
  const textAfterHash = textAfter ? hash(textAfter) : '';
  if (run !== timer) return; // Sync was paused during the reads.
  if (privateBefore || privateAfter) {
    // Remember what was skipped, so it is not sent once the marker disappears.
    lastText = textAfterHash;
    lastImage = imageState.fingerprint;
    return;
  }
  if (textAfterHash !== textHash) return;
  if (textHash !== lastText) {
    const seeding = lastText === null;
    lastText = textHash;
    if (text && !seeding && policy.allows('text') && Buffer.byteLength(text) <= policy.get().maxTextBytes) notify(record('text', text, 'local'));
  }
  const { png, fingerprint } = imageState;
  const previous = lastImage;
  if (png && previous !== null && fingerprint !== previous) {
    // Confirm the new image is still there and still not private before sending it.
    if ((await readImageState()).fingerprint !== fingerprint || await isPrivateClipboard()) return;
    if (run !== timer || !policy.allows('image')) return;
  }
  lastImage = fingerprint;
  // Re-enabling sync seeds the current image without sending copies made while disabled.
  if (!png || previous === null || fingerprint === previous) return;
  const img = nativeImage.createFromBuffer(png);
  const encoded = img.toPNG();
  if (encoded.length <= policy.get().maxImageBytes) {
    notify(record('image', encoded, 'local', img));
  }
}

async function poll() {
  if (polling) return; // Skip this tick instead of queueing polls behind a slow one.
  polling = true;
  const run = timer;
  try { await exclusive(() => checkClipboard(run)); }
  catch (err) { console.error('[Clipboard] Poll failed:', err.message); }
  finally { polling = false; }
}

function startMonitoring() {
  if (timer) return;
  lastText = lastImage = null;
  timer = setInterval(poll, 500);
  return poll();
}
function stopMonitoring() { clearInterval(timer); timer = null; }

function writeToClipboard(item, source, options) { return exclusive(() => writeItem(item, source, options)); }

async function writeItem(item, source = 'remote', { fromHistory = false, authorize = () => {} } = {}) {
  try {
    // Checked here, not when the item was queued: access may have changed since.
    authorize();
    if (source === 'remote' && !fromHistory) policy.assert(item.type);
    let value = item.content;
    let img;
    let fingerprint = '';
    if (item.type === 'text') {
      if (typeof value !== 'string' || !value.length || Buffer.byteLength(value) > policy.get().maxTextBytes) throw new Error('Text is empty or exceeds the size limit');
      // Electron resolves writes even if Windows refused them, so always read back.
      await clipboard.writeText(value);
      if (await clipboard.readText() !== value) throw new Error('Windows did not retain the clipboard text');
    } else if (item.type === 'image') {
      const decoded = validateImage(value);
      img = decoded.img; value = decoded.png;
      fingerprint = imageFingerprint(img);
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([value], { type: 'image/png' }) })]);
      const actual = await readPNG();
      if (!actual.length || imageFingerprint(nativeImage.createFromBuffer(actual)) !== fingerprint) throw new Error('Windows did not retain the clipboard image');
    } else throw new Error('Unsupported clipboard type');
    // Track both formats instead of suppressing every change for one second. Use what was
    // written, not a new read, so a copy made in the meantime is still synced.
    lastText = img ? '' : hash(value);
    lastImage = policy.allows('image') ? fingerprint : null;
    // History copies only restore the clipboard; they are not new history events.
    if (fromHistory) return { ok: true, id: item.id };
    const entry = record(item.type, value, source, img);
    notify(entry);
    return { ok: true, id: entry.id };
  } catch (err) { return { ok: false, error: err.message }; }
}

async function copyHistoryItem(id) {
  expireHistory();
  const item = history.find((entry) => entry.id === id);
  if (!item) return { ok: false, error: 'This history item has expired' };
  try {
    const content = item.type === 'image' ? fs.readFileSync(getImagePath(id)) : item.content;
    // Re-copying received content must not turn it into an outbound local update.
    return writeToClipboard({ id: item.id, type: item.type, content }, item.source, { fromHistory: true });
  } catch (_) { return { ok: false, error: 'The clipboard image is no longer available' }; }
}

module.exports = { configure, getImagePath, trimHistory, startMonitoring, stopMonitoring,
  getHistory, clearHistory, writeToClipboard, copyHistoryItem,
  onClipboardChange: (callback) => callbacks.push(callback) };
