'use strict';
// Electron 44 made the clipboard asynchronous. These tests hold a clipboard call
// open and check what happens when something else arrives in the meantime.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { load, temporary, fakeElectron, pngHeader } = require('./helpers');
const { createPolicy } = require('../src/main/settings');
const { attachTransferHandler, createReceiptCache } = require('../src/main/transfer');

const settle = () => new Promise(setImmediate);

// Holds the next call of object[method] until release() is called.
function hold(object, method) {
  const original = object[method];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  object[method] = async (...args) => { object[method] = original; await gate; return original(...args); };
  return release;
}

async function setup(t) {
  const electron = fakeElectron(), policy = createPolicy(), calls = [], events = [];
  let tick, timers = 0, now = 0;
  for (const method of ['readText', 'writeText', 'read', 'write']) {
    const original = electron.clipboard[method];
    electron.clipboard[method] = (...args) => { calls.push(method); return original(...args); };
  }
  const monitor = load('src/main/clipboard-monitor.js', { electron }, {
    setInterval: (callback) => { tick = callback; return ++timers; }, clearInterval() {},
    performance: { now: () => now }, console: { error() {} },
  });
  monitor.configure({ dataDir: temporary(t), syncPolicy: policy });
  await monitor.startMonitoring();
  monitor.onClipboardChange((item) => events.push([item.source, item.content || item.type]));
  calls.length = 0;
  return { electron, clipboard: electron.clipboard, policy, monitor, calls, events, poll: () => tick(), advance: (ms) => { now += ms; } };
}

function socket(options) {
  const ws = new EventEmitter(), output = [];
  Object.assign(ws, { readyState: 1, send: (raw) => output.push(JSON.parse(raw)) });
  attachTransferHandler(ws, { policy: createPolicy(), receipts: createReceiptCache(), ...options });
  const text = (id, content) => ws.emit('message', Buffer.from(JSON.stringify({ type: 'clipboard-text', id, content })), false);
  return { ws, output, text };
}

test('polls never overlap or pile up behind a slow clipboard', async (t) => {
  const f = await setup(t);
  await f.clipboard.writeText('copied once'); f.calls.length = 0;
  const release = hold(f.clipboard, 'readText');
  const first = f.poll();
  await settle();
  const before = f.calls.length;
  await Promise.all([f.poll(), f.poll(), f.poll()]);
  assert.equal(f.calls.length, before, 'ticks during a poll do not touch the clipboard');
  release(); await first; await settle();
  assert.deepEqual(f.events, [['local', 'copied once']]);
  await f.poll();
  assert.equal(f.events.length, 1);
});

test('overlapping writes run one after another, each verified before the next', async (t) => {
  const f = await setup(t);
  const release = hold(f.clipboard, 'writeText');
  const writes = [f.monitor.writeToClipboard({ type: 'text', content: 'first' }),
    f.monitor.writeToClipboard({ type: 'image', content: pngHeader }),
    f.monitor.writeToClipboard({ type: 'text', content: 'last' })];
  await settle();
  assert.deepEqual(f.calls, [], 'later writes wait for the first');
  release();
  assert.deepEqual((await Promise.all(writes)).map((result) => result.ok), [true, true, true]);
  assert.deepEqual(f.calls, ['writeText', 'readText', 'write', 'read', 'writeText', 'readText']);
  assert.deepEqual(f.events, [['remote', 'first'], ['remote', 'image'], ['remote', 'last']]);
  await f.poll();
  assert.equal(f.events.length, 3, 'nothing is echoed');
});

test('a poll during a phone write waits, and a write during a poll waits', async (t) => {
  const f = await setup(t);
  let release = hold(f.clipboard, 'writeText');
  const write = f.monitor.writeToClipboard({ type: 'text', content: 'from phone' });
  const poll = f.poll();
  await settle();
  assert.deepEqual(f.calls, []);
  release(); await Promise.all([write, poll]);
  assert.deepEqual(f.events, [['remote', 'from phone']]);

  await f.clipboard.writeText('from Windows');
  release = hold(f.clipboard, 'readText');
  const polling = f.poll();
  const second = f.monitor.writeToClipboard({ type: 'text', content: 'from phone again' });
  await settle();
  assert.equal(f.electron.state.text, 'from Windows');
  release(); await Promise.all([polling, second]); await f.poll();
  assert.deepEqual(f.events.slice(1), [['local', 'from Windows'], ['remote', 'from phone again']]);
});

test('a local copy made right after a phone write is still synced', async (t) => {
  const f = await setup(t);
  const { readText } = f.clipboard;
  // Replace the text as soon as the write has been verified.
  f.clipboard.readText = async () => { const text = await readText(); f.clipboard.readText = readText; f.electron.state.text = 'local'; return text; };
  assert.equal((await f.monitor.writeToClipboard({ type: 'text', content: 'remote' })).ok, true);
  await f.poll();
  assert.deepEqual(f.events, [['remote', 'remote'], ['local', 'local']]);
});

test('a locked clipboard hides the privacy markers, so nothing is sent until it is readable', async (t) => {
  const f = await setup(t), { read } = f.clipboard;
  // What Electron 45 does: after about 25 ms or more it lists the formats without the markers.
  const locked = async () => { f.advance(25); return [{ types: ['text/plain'], getType: async () => new Blob(['']) }]; };
  await f.clipboard.writeText('hunter2');
  f.electron.state.formats = { ExcludeClipboardContentFromMonitorProcessing: Buffer.from([0]) };
  f.clipboard.read = locked; await f.poll();
  assert.deepEqual(f.events, []);
  f.clipboard.read = read; await f.poll();
  assert.deepEqual(f.events, [], 'the marker is honoured once it can be read');
  // An ordinary copy is delayed by the lock, not lost.
  await f.clipboard.writeText('ordinary');
  f.clipboard.read = locked; await f.poll();
  assert.deepEqual(f.events, []);
  f.clipboard.read = read; await f.poll();
  assert.deepEqual(f.events, [['local', 'ordinary']]);
});

test('privacy markers match in any letter case', async (t) => {
  const f = await setup(t);
  await f.clipboard.writeText('hunter2');
  f.electron.state.formats = { excludeclipboardcontentfrommonitorprocessing: Buffer.from([0]) };
  await f.poll();
  assert.deepEqual(f.events, []);
});

test('stopping during a poll sends nothing, and restarting skips what was copied before', async (t) => {
  const f = await setup(t);
  for (const restart of [false, true]) {
    await f.clipboard.writeText(`copied before stop, restart ${restart}`);
    const release = hold(f.clipboard, 'readText');
    const poll = f.poll();
    await settle();
    f.monitor.stopMonitoring();
    if (restart) f.monitor.startMonitoring();
    release(); await poll;
    assert.deepEqual(f.events, []);
    assert.equal(f.monitor.getHistory().length, 0);
    await f.monitor.startMonitoring(); await f.poll(); await f.poll();
    assert.deepEqual(f.events, []);
  }
  await f.clipboard.writeText('copied after resume'); await f.poll();
  assert.deepEqual(f.events, [['local', 'copied after resume']]);
});

test('image sync turned off while an image is being confirmed sends nothing', async (t) => {
  const f = await setup(t), { read } = f.clipboard;
  f.electron.state.image = Buffer.concat([pngHeader, Buffer.from('new')]);
  let reads = 0;
  // Reads per poll: privacy, image, privacy, then image and privacy again to confirm.
  f.clipboard.read = async () => { if (++reads === 5) f.policy.update({ syncImages: false }); return read(); };
  await f.poll();
  assert.equal(reads, 5);
  assert.deepEqual(f.events, []);
});

test('write access is checked again when a queued write reaches the clipboard', async (t) => {
  const f = await setup(t);
  let allowed = true;
  const authorize = () => { if (!allowed) throw new Error('Write permission is disabled on Windows'); };
  const release = hold(f.clipboard, 'writeText');
  const first = f.monitor.writeToClipboard({ type: 'text', content: 'first' }, 'remote', { authorize });
  const second = f.monitor.writeToClipboard({ type: 'text', content: 'second' }, 'remote', { authorize });
  await settle();
  allowed = false; release();
  assert.equal((await first).ok, true);
  assert.deepEqual({ ...await second }, { ok: false, error: 'Write permission is disabled on Windows' });
  assert.equal(f.electron.state.text, 'first');
});

test('a retry on a new connection waits for the first write instead of writing twice', async () => {
  const receipts = createReceiptCache(), written = [], finish = [];
  const write = ({ content }) => { written.push(content); return new Promise((resolve) => finish.push(resolve)); };
  const a = socket({ receipts, write }), b = socket({ receipts, write });
  a.text('same', 'hello'); b.text('same', 'hello'); b.text('next', 'newer');
  await settle();
  assert.deepEqual(written, ['hello'], 'nothing else is written while the first write is open');
  assert.deepEqual(b.output, []);
  finish.shift()({ ok: true }); await settle();
  assert.deepEqual(written, ['hello', 'newer']);
  assert.deepEqual([a.output, b.output], [[{ type: 'transfer-result', id: 'same', ok: true }], [{ type: 'transfer-result', id: 'same', ok: true }]]);
  finish.shift()({ ok: true }); await settle();
  assert.equal(b.output[1].id, 'next');
});

test('a failed write leaves no receipt, so the queued retry writes', async () => {
  const receipts = createReceiptCache(), results = [{ ok: false, error: 'Clipboard busy' }, { ok: true }];
  const s = socket({ receipts, write: async () => results.shift() });
  s.text('id', 'hello'); s.text('id', 'hello');
  await settle();
  assert.deepEqual(s.output.map((message) => message.ok), [false, true]);
  assert.deepEqual(results, []);
});

test('transfers queued behind a slow write are authorized late and limited in number', async () => {
  let allowed = true, finish;
  const written = [];
  const s = socket({ authorize: () => { if (!allowed) throw new Error('Write permission is disabled on Windows'); },
    write: ({ content }) => { written.push(content); return new Promise((resolve) => { finish = resolve; }); } });
  for (let i = 1; i <= 5; i++) s.text(`t${i}`, `text ${i}`);
  await settle();
  assert.deepEqual(s.output.map((message) => message.id), ['t5']);
  assert.match(s.output[0].error, /earlier transfers/);
  allowed = false; finish({ ok: true }); await settle();
  assert.deepEqual(written, ['text 1']);
  assert.deepEqual(s.output.slice(1).map((message) => [message.id, message.ok]), [['t1', true], ['t2', false], ['t3', false], ['t4', false]]);
});
