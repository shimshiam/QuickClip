'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { imageSize } = require('../src/main/image-size');

function load(relative, mocks = {}, globals = {}) {
  const filename = path.resolve(__dirname, '..', relative);
  const module = { exports: {} };
  const realRequire = createRequire(filename);
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, exports: module.exports, __dirname: path.dirname(filename), __filename: filename,
    Buffer, Blob, URL, setInterval, clearInterval, setTimeout, clearTimeout,
    // A fixed clock, so a busy test machine never looks like a locked clipboard.
    performance: { now: () => 0 },
    console, ...globals, require: (name) => name in mocks ? mocks[name] : realRequire(name),
  }, { filename });
  return module.exports;
}
function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quickclip-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
class ClipboardItem {
  constructor(data) { this.data = data; this.types = Object.keys(data); }
  async getType(type) { return this.data[type]; }
}
// In-memory stand-in for the promise-based clipboard of Electron 44 and later.
// Images are encoded bytes; `formats` holds raw Windows formats by name.
function fakeClipboard() {
  const state = { text: '', image: Buffer.alloc(0), fail: false, formats: {} };
  const replace = (text, image) => {
    if (state.fail) throw new Error('Clipboard busy');
    Object.assign(state, { text, image, formats: {} });
  };
  return { state, ClipboardItem, clipboard: {
    readText: async () => state.text,
    writeText: async (text) => replace(text, Buffer.alloc(0)),
    read: async () => {
      const data = {};
      if (state.text) data['text/plain'] = new Blob([state.text]);
      if (state.image.length) data['image/png'] = new Blob([state.image]);
      for (const [name, bytes] of Object.entries(state.formats)) data[`electron application/osclipboard;format="${name}"`] = new Blob([bytes]);
      return [new ClipboardItem(data)];
    },
    write: async ([item]) => replace('', Buffer.from(await (await item.getType('image/png')).arrayBuffer())),
  } };
}
function fakeElectron() {
  const image = (buffer) => ({
    isEmpty: () => !buffer.length,
    toPNG: () => Buffer.from(buffer),
    toBitmap: () => Buffer.from(buffer),
    toDataURL: () => 'data:image/png;base64,dGh1bWI=',
    getSize: () => imageSize(buffer),
    resize: () => image(Buffer.from('thumb')),
  });
  return { ...fakeClipboard(), shell: {}, nativeImage: {
    createFromBuffer: (buffer) => image(buffer[0] === 137 ? buffer : Buffer.alloc(0)),
  } };
}
// Header fixture for mocked decoding. Real native decoding is tested by the
// Electron smoke test using nativeImage-generated PNG bytes.
const pngHeader = Buffer.alloc(24);
Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(pngHeader);
pngHeader.write('IHDR', 12); pngHeader.writeUInt32BE(400, 16); pngHeader.writeUInt32BE(300, 20);
module.exports = { load, temporary, fakeClipboard, fakeElectron, pngHeader };
