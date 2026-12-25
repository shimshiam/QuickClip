'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { load, temporary, fakeElectron, pngHeader } = require('./helpers');
const { createPolicy, validateSettings } = require('../src/main/settings');
const { migrateData, retireLegacyCertificates } = require('../src/main/storage');
const { attachTransferHandler, createReceiptCache } = require('../src/main/transfer');
const { createDelivery } = require('../src/pwa/delivery');
const { imageSize } = require('../src/main/image-size');

test('migration preserves credentials and bytes, rewrites paths, and is idempotent', (t) => {
  const root = temporary(t), old = path.join(root, 'legacy'), target = path.join(root, 'user', 'runtime');
  fs.mkdirSync(path.join(old, 'certs'), { recursive: true });
  fs.mkdirSync(path.join(old, 'received'));
  fs.writeFileSync(path.join(old, 'config.json'), JSON.stringify({ token: 'unchanged' }));
  fs.writeFileSync(path.join(old, 'certs', 'ca.key'), 'test certificate key');
  const file = path.join(old, 'received', 'example.txt'); fs.writeFileSync(file, 'file contents');
  fs.writeFileSync(path.join(old, 'received', 'index.json'), JSON.stringify([{ id: '1', path: file }]));
  migrateData(old, target);
  assert.equal(fs.readFileSync(path.join(target, 'certs', 'ca.key'), 'utf8'), 'test certificate key');
  assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'config.json'))).token, 'unchanged');
  const index = JSON.parse(fs.readFileSync(path.join(target, 'received', 'index.json')));
  assert.equal(index[0].path, path.join(target, 'received', 'example.txt'));
  assert.equal(fs.readFileSync(index[0].path, 'utf8'), 'file contents');
  assert.equal(fs.readFileSync(file, 'utf8'), 'file contents');
  fs.writeFileSync(path.join(target, 'config.json'), 'new configuration');
  migrateData(old, target);
  assert.equal(fs.readFileSync(path.join(target, 'config.json'), 'utf8'), 'new configuration');
});

test('legacy certificates are removed only after a completed migration', (t) => {
  const root = temporary(t), old = path.join(root, 'legacy'), target = path.join(root, 'runtime');
  fs.mkdirSync(path.join(old, 'certs'), { recursive: true });
  fs.mkdirSync(path.join(old, 'received'));
  fs.writeFileSync(path.join(old, 'certs', 'ca.key'), 'legacy CA key');
  fs.writeFileSync(path.join(old, 'received', 'keep.txt'), 'user file');
  assert.equal(retireLegacyCertificates(old, target), false, 'no migration yet');
  assert.equal(fs.existsSync(path.join(old, 'certs', 'ca.key')), true);
  migrateData(old, target);
  assert.equal(retireLegacyCertificates(old, target), true);
  assert.equal(fs.existsSync(path.join(old, 'certs')), false);
  assert.equal(fs.readFileSync(path.join(target, 'certs', 'ca.key'), 'utf8'), 'legacy CA key');
  assert.equal(fs.readFileSync(path.join(old, 'received', 'keep.txt'), 'utf8'), 'user file');
  assert.equal(retireLegacyCertificates(old, target), false, 'idempotent');
});

test('legacy certificate cleanup removes a link without touching its target', (t) => {
  const root = temporary(t), old = path.join(root, 'legacy'), target = path.join(root, 'runtime');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'precious.key'), 'not ours');
  fs.mkdirSync(old); fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'migration.json'), '{}');
  fs.symlinkSync(outside, path.join(old, 'certs'), 'junction');
  assert.equal(retireLegacyCertificates(old, target), true);
  assert.equal(fs.existsSync(path.join(old, 'certs')), false);
  assert.equal(fs.readFileSync(path.join(outside, 'precious.key'), 'utf8'), 'not ours');
});

test('failed migration never publishes partial data or changes the source', (t) => {
  const root = temporary(t), old = path.join(root, 'old'), target = path.join(root, 'runtime');
  fs.mkdirSync(path.join(old, 'received'), { recursive: true });
  const raw = '{broken-index';
  fs.writeFileSync(path.join(old, 'received', 'index.json'), raw);
  assert.throws(() => migrateData(old, target));
  assert.equal(fs.existsSync(target), false);
  assert.deepEqual(fs.readdirSync(root).filter((name) => name.startsWith('quickclip-migration-')), [], 'no staging copy left behind');
  assert.equal(fs.readFileSync(path.join(old, 'received', 'index.json'), 'utf8'), raw);
});

test('image history stores metadata, copies full bytes, prunes and clears files', async (t) => {
  const dataDir = temporary(t), policy = createPolicy({ maxHistory: 2 });
  const electron = fakeElectron();
  const monitor = load('src/main/clipboard-monitor.js', { electron });
  monitor.configure({ dataDir, syncPolicy: policy });
  const image = Buffer.concat([pngHeader, Buffer.alloc(1024 * 1024)]);
  const result = await monitor.writeToClipboard({ type: 'image', content: image });
  assert.equal(result.ok, true);
  const imagePath = monitor.getImagePath(result.id);
  assert.equal(monitor.getHistory()[0].content, undefined);
  assert.ok(JSON.stringify(monitor.getHistory()).length < 1000);
  electron.state.image = Buffer.alloc(0);
  assert.equal((await monitor.copyHistoryItem(result.id)).ok, true);
  assert.deepEqual(electron.state.image, image);
  await monitor.writeToClipboard({ type: 'text', content: 'next' });
  assert.equal(fs.existsSync(imagePath), true);
  policy.update({ maxHistory: 1 }); monitor.trimHistory();
  assert.equal(fs.existsSync(imagePath), false);
  assert.equal(monitor.getHistory().length, 1);
  monitor.clearHistory();
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'clipboard-images')), []);
  assert.equal((await monitor.copyHistoryItem(result.id)).ok, false);
});

test('migration retains unavailable index entries without blocking intact files', (t) => {
  const root = temporary(t), old = path.join(root, 'old'), target = path.join(root, 'runtime');
  fs.mkdirSync(path.join(old, 'received'), { recursive: true });
  fs.writeFileSync(path.join(old, 'received', 'index.json'), JSON.stringify([{ id: 'missing', path: path.join(old, 'received', 'gone.txt') }]));
  migrateData(old, target);
  const index = JSON.parse(fs.readFileSync(path.join(target, 'received', 'index.json')));
  assert.equal(index[0].id, 'missing');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(target, 'migration.json'))).missingFileIds, ['missing']);
});

test('remote writes do not echo and a new local change is detected immediately', async (t) => {
  const dataDir = temporary(t), policy = createPolicy(), electron = fakeElectron();
  let poll;
  const monitor = load('src/main/clipboard-monitor.js', { electron }, {
    setInterval: (callback) => { poll = callback; return 1; }, clearInterval() {},
  });
  monitor.configure({ dataDir, syncPolicy: policy }); await monitor.startMonitoring();
  const events = []; monitor.onClipboardChange((item) => events.push(item));
  await monitor.writeToClipboard({ type: 'text', content: 'remote' }); await poll();
  assert.equal(events.length, 1);
  await electron.clipboard.writeText('local immediately'); await poll();
  assert.equal(events[1].source, 'local');
  policy.update({ syncText: false }); await electron.clipboard.writeText('private'); await poll();
  assert.equal(events.length, 2);
  assert.equal((await monitor.writeToClipboard({ type: 'text', content: 'disabled' })).ok, false);
});

for (const type of ['text', 'image']) {
  test(`copying received ${type} history does not echo, including while sync is paused`, async (t) => {
    const electron = fakeElectron(), policy = createPolicy();
    let poll;
    const monitor = load('src/main/clipboard-monitor.js', { electron }, {
      setInterval: (callback) => { poll = callback; return 1; }, clearInterval() {},
    });
    const dataDir = temporary(t);
    monitor.configure({ dataDir, syncPolicy: policy });
    await monitor.startMonitoring();
    const outbound = [], events = [];
    monitor.onClipboardChange((item) => {
      events.push(item);
      if (item.source === 'local') outbound.push(item);
    });
    const content = type === 'text' ? 'from iPhone' : pngHeader;
    const received = await monitor.writeToClipboard({ type, content });
    assert.equal(received.ok, true);
    await electron.clipboard.writeText('another Windows copy'); await poll();
    assert.equal(outbound.length, 1);
    const originalHistory = JSON.stringify(monitor.getHistory());
    for (const paused of [false, true]) {
      policy.pause(paused);
      const copied = await monitor.copyHistoryItem(received.id);
      assert.equal(copied.ok, true);
      assert.equal(copied.id, received.id);
      if (type === 'text') assert.equal(electron.state.text, content);
      else assert.deepEqual(electron.state.image, content);
      await poll(); await poll();
      assert.equal(outbound.length, 1);
      assert.equal(events.length, 2);
      assert.equal(JSON.stringify(monitor.getHistory()), originalHistory);
      if (type === 'image') assert.equal(fs.readdirSync(path.join(dataDir, 'clipboard-images')).length, 1);
    }
    policy.pause(false); await poll();
    await electron.clipboard.writeText('new Windows copy'); await poll();
    assert.equal(outbound.length, 2);
    assert.equal(outbound[1].content, 'new Windows copy');
    assert.equal((await monitor.copyHistoryItem(outbound[0].id)).ok, true);
    await poll();
    assert.equal(outbound.length, 2);
    assert.equal(events.length, 3);
    assert.equal(monitor.getHistory().length, 3);
    assert.equal(electron.state.text, 'another Windows copy');
  });
}

test('settings reject invalid values without mutating current policy', () => {
  const policy = createPolicy();
  assert.throws(() => policy.update({ syncText: 'false' }));
  assert.throws(() => policy.update({ maxHistory: 0 }));
  assert.throws(() => policy.update({ maxImageBytes: 20971521 }));
  assert.equal(policy.get().syncText, true);
  assert.equal(validateSettings({ maxHistory: 12 }).maxHistory, 12);
  policy.pause(true); assert.equal(policy.allows('text'), false);
  policy.pause(false); assert.equal(policy.allows('text'), true);
});

test('image dimensions reject oversized decoded images before invoking native decoding', async (t) => {
  const electron = fakeElectron();
  let calls = 0;
  electron.nativeImage.createFromBuffer = () => { calls++; throw new Error('Must not decode'); };
  const monitor = load('src/main/clipboard-monitor.js', { electron });
  monitor.configure({ dataDir: temporary(t), syncPolicy: createPolicy() });
  const bomb = Buffer.from(pngHeader); bomb.writeUInt32BE(1000000, 16);
  assert.equal((await monitor.writeToClipboard({ type: 'image', content: bomb })).ok, false);
  assert.equal(calls, 0);
  assert.throws(() => imageSize(Buffer.from('invalid')));
  const jpeg = Buffer.from([255,216,255,192,0,11,8,0,30,0,40,1,1,17,0]);
  assert.deepEqual(imageSize(jpeg), { width: 40, height: 30 });
});

test('unfinished images expire and the same socket accepts the next transfer', async () => {
  const ws = new EventEmitter(); ws.readyState = 1;
  const output = []; ws.send = (raw) => output.push(JSON.parse(raw));
  attachTransferHandler(ws, { policy: createPolicy(), receipts: createReceiptCache(),
    write: () => ({ ok: true }), imageTimeout: 10 });
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'clipboard-image', id: 'image', size: 20 })), false);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.match(output[0].error, /expired/);
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'clipboard-text', id: 'text', content: 'next' })), false);
  await new Promise(setImmediate);
  assert.equal(output[1].ok, true);
  ws.emit('close');
});

test('phone waits for acknowledgement and retries with the same ID', async (t) => {
  const states = [], sent = [];
  const delivery = createDelivery({ timeout: 10, send: (msg) => sent.push(msg), onState: (s) => states.push(s) });
  t.after(() => delivery.dispose());
  delivery.start({ id: 'one', type: 'clipboard-text', content: 'hello' });
  assert.equal(states.at(-1).state, 'sending');
  delivery.receive({ id: 'other', ok: true }); assert.equal(states.at(-1).state, 'sending');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(states.at(-1).state, 'unconfirmed');
  delivery.disconnect(); delivery.retry();
  assert.equal(sent[0].id, sent[1].id);
  delivery.receive({ id: 'one', ok: true });
  assert.equal(states.at(-1).state, 'sent');
  delivery.start({ id: 'two' }); delivery.receive({ id: 'two', ok: false, error: 'Clipboard busy' });
  assert.equal(states.at(-1).error, 'Clipboard busy');
});

test('secrets marked private by password managers are never synced', async (t) => {
  const dataDir = temporary(t), policy = createPolicy(), electron = fakeElectron();
  let poll;
  const monitor = load('src/main/clipboard-monitor.js', { electron }, {
    setInterval: (callback) => { poll = callback; return 1; }, clearInterval() {},
  });
  monitor.configure({ dataDir, syncPolicy: policy }); await monitor.startMonitoring();
  const events = []; monitor.onClipboardChange((item) => events.push(item));
  const copySecret = async (text, formats) => { await electron.clipboard.writeText(text); electron.state.formats = formats; await poll(); };
  const dword = (value) => { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b; };

  await copySecret('hunter2', { ExcludeClipboardContentFromMonitorProcessing: Buffer.from([0]) });
  await copySecret('p@ssw0rd', { CanIncludeInClipboardHistory: dword(0) });
  await copySecret('cloud-secret', { CanUploadToCloudClipboard: dword(0) });
  await copySecret('viewer-secret', { 'Clipboard Viewer Ignore': Buffer.alloc(0) });
  assert.equal(events.length, 0);
  assert.equal(monitor.getHistory().length, 0);

  // The marker vanishing (same text still on the clipboard) must not leak it later.
  electron.state.formats = {}; await poll();
  assert.equal(events.length, 0);

  // Explicitly allowed content and ordinary copies still sync.
  await copySecret('shareable', { CanIncludeInClipboardHistory: dword(1) });
  await copySecret('ordinary text', {});
  assert.deepEqual(events.map((item) => item.content), ['shareable', 'ordinary text']);

  // Unreadable markers fail closed.
  await electron.clipboard.writeText('unknown'); electron.clipboard.read = async () => { throw new Error('busy'); }; await poll();
  assert.equal(events.length, 2);
});

test('stale migration folders (possible CA key copies) are removed on start, without following links', (t) => {
  const root = temporary(t), target = path.join(root, 'runtime');
  const stale = path.join(root, 'quickclip-migration-Ab12Cd');
  fs.mkdirSync(path.join(stale, 'certs'), { recursive: true });
  fs.writeFileSync(path.join(stale, 'certs', 'ca.key'), 'stale key copy');
  const outside = path.join(root, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
  fs.symlinkSync(outside, path.join(root, 'quickclip-migration-Zz99Yy'), 'junction');
  fs.mkdirSync(path.join(root, 'quickclip-migration-notours-folder'));
  migrateData(path.join(root, 'legacy'), target);
  assert.equal(fs.existsSync(stale), false);
  assert.equal(fs.existsSync(path.join(root, 'quickclip-migration-Zz99Yy')), false);
  assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'keep');
  assert.equal(fs.existsSync(path.join(root, 'quickclip-migration-notours-folder')), true, 'only names QuickClip creates');
  assert.equal(fs.existsSync(path.join(target, 'migration.json')), true);
});

test('a secret replaced while the clipboard is being read is never sent', async (t) => {
  const dataDir = temporary(t), policy = createPolicy(), electron = fakeElectron();
  let poll;
  const monitor = load('src/main/clipboard-monitor.js', { electron }, {
    setInterval: (callback) => { poll = callback; return 1; }, clearInterval() {},
  });
  monitor.configure({ dataDir, syncPolicy: policy }); await monitor.startMonitoring();
  const events = []; monitor.onClipboardChange((item) => events.push(item.content));
  // The first read catches a password; by the time markers are checked it has
  // already been replaced, so the markers look clean.
  electron.state.text = 'later';
  const reads = ['hunter2'];
  const readText = electron.clipboard.readText;
  electron.clipboard.readText = async () => (reads.length ? reads.shift() : readText());
  await poll();
  assert.deepEqual(events, []);
  await poll();
  assert.deepEqual(events, ['later']);
});

test('short opt-out clipboard buffers fail closed and atomicJSON cleans up temporary files on rename error', async (t) => {
  const dataDir = temporary(t), policy = createPolicy(), electron = fakeElectron();
  let poll;
  const monitor = load('src/main/clipboard-monitor.js', { electron }, {
    setInterval: (callback) => { poll = callback; return 1; }, clearInterval() {},
  });
  monitor.configure({ dataDir, syncPolicy: policy }); await monitor.startMonitoring();
  const events = []; monitor.onClipboardChange((item) => events.push(item));
  await electron.clipboard.writeText('short-secret');
  electron.state.formats = { CanIncludeInClipboardHistory: Buffer.from([0]) };
  await poll();
  assert.equal(events.length, 0);

  const root = temporary(t), target = path.join(root, 'config.json');
  const storage = load('src/main/storage.js', {
    fs: { ...fs, renameSync: () => { throw new Error('Defender lock'); } },
  });
  assert.throws(() => storage.atomicJSON(target, { ok: true }), /Defender lock/);
  assert.deepEqual(fs.readdirSync(root), [], 'temporary file must be removed when rename fails');
});
