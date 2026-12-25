'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { load, temporary, fakeElectron, pngHeader } = require('./helpers');
const { createPolicy } = require('../src/main/settings');

function setup(t, settings = {}) {
  const policy = createPolicy(settings), electron = fakeElectron();
  let poll;
  const counts = { reads: 0, bitmaps: 0, encodes: 0 };
  const { read } = electron.clipboard, { createFromBuffer } = electron.nativeImage;
  electron.clipboard.read = async () => {
    const [item] = await read(), getType = item.getType.bind(item);
    item.getType = (type) => { if (type === 'image/png') counts.reads++; return getType(type); };
    return [item];
  };
  electron.nativeImage.createFromBuffer = (buffer) => {
    const img = createFromBuffer(buffer);
    return { ...img, toBitmap: () => { counts.bitmaps++; return img.toBitmap(); },
      toPNG: () => { counts.encodes++; return img.toPNG(); } };
  };
  function image(pixels, width = 400, height = 300, bytes = 100) {
    const png = Buffer.alloc(bytes);
    pngHeader.copy(png); png.writeUInt32BE(width, 16); png.writeUInt32BE(height, 20); png.write(pixels, 24);
    return png;
  }
  const monitor = load('src/main/clipboard-monitor.js', { electron }, {
    setInterval: (fn) => { poll = fn; return 1; }, clearInterval() {},
  });
  monitor.configure({ dataDir: temporary(t), syncPolicy: policy });
  return { monitor, policy, counts, image, set: (value) => { electron.state.image = value || Buffer.alloc(0); }, poll: () => poll() };
}

test('startup and unchanged pixels never encode PNG; changed pixels and dimensions do', async (t) => {
  const f = setup(t);
  f.set(f.image('initial')); await f.monitor.startMonitoring();
  for (let i = 0; i < 5; i++) { f.set(f.image('initial')); await f.poll(); }
  assert.equal(f.counts.encodes, 0);
  assert.equal(f.counts.bitmaps, 1, 'an unchanged image is decoded once, not on every poll');
  f.set(f.image('changed')); await f.poll(); await f.poll();
  assert.equal(f.counts.encodes, 1);
  assert.equal(f.monitor.getHistory().length, 1);
  f.set(f.image('changed', 300, 400)); await f.poll();
  assert.equal(f.counts.encodes, 2);
  // Clearing and re-copying identical pixels must still be a new local copy.
  f.set(null); await f.poll(); f.set(f.image('changed', 300, 400)); await f.poll();
  assert.equal(f.monitor.getHistory().length, 3);
});

test('oversized images never access pixels or encode, including startup and resume', async (t) => {
  const f = setup(t);
  f.set(f.image('huge', 10000, 10000)); await f.monitor.startMonitoring(); await f.poll();
  f.monitor.stopMonitoring(); await f.monitor.startMonitoring(); await f.poll();
  assert.equal(f.counts.bitmaps, 0);
  assert.equal(f.counts.encodes, 0);
  assert.equal(f.monitor.getHistory().length, 0);
  f.set(f.image('valid')); await f.poll();
  assert.equal(f.counts.encodes, 1);
  assert.equal(f.monitor.getHistory().length, 1);
});

test('disabled or paused image sync skips reads and does not send old images when re-enabled', async (t) => {
  const f = setup(t, { syncImages: false });
  f.set(f.image('private')); await f.monitor.startMonitoring(); await f.poll();
  assert.equal(f.counts.reads, 0);
  f.policy.update({ syncImages: true }); await f.poll();
  assert.equal(f.counts.encodes, 0);
  f.set(f.image('new')); await f.poll();
  assert.equal(f.monitor.getHistory().length, 1);
  const reads = f.counts.reads;
  f.policy.pause(true); f.set(f.image('paused')); await f.poll();
  assert.equal(f.counts.reads, reads);
  f.policy.pause(false); await f.poll();
  assert.equal(f.monitor.getHistory().length, 1);
});

test('images above the byte limit are encoded once and excluded from history', async (t) => {
  const f = setup(t, { maxImageBytes: 50 });
  await f.monitor.startMonitoring();
  f.set(f.image('too large', 400, 300, 100)); await f.poll(); await f.poll();
  assert.equal(f.counts.encodes, 1);
  assert.equal(f.monitor.getHistory().length, 0);
  f.set(f.image('small', 400, 300, 40)); await f.poll();
  assert.equal(f.monitor.getHistory().length, 1);
});

test('remote images do not echo and a same-size local replacement is detected', async (t) => {
  const electron = fakeElectron(), policy = createPolicy();
  let poll;
  const monitor = load('src/main/clipboard-monitor.js', { electron }, {
    setInterval: (fn) => { poll = fn; return 1; }, clearInterval() {},
  });
  monitor.configure({ dataDir: temporary(t), syncPolicy: policy }); await monitor.startMonitoring();
  assert.equal((await monitor.writeToClipboard({ type: 'image', content: pngHeader })).ok, true);
  await poll(); await poll(); assert.equal(monitor.getHistory().length, 1);
  electron.state.image = Buffer.concat([pngHeader, Buffer.from('different pixels')]);
  await poll(); assert.equal(monitor.getHistory().length, 2);
  assert.equal(monitor.getHistory()[0].source, 'local');
});
