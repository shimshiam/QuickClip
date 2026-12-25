'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Exercise the production hydration and invalidation functions with controlled
// response ordering, including replies that arrive after permission removal.
function phone(fetch) {
  const source = fs.readFileSync(path.join(__dirname, '../src/pwa/app.js'), 'utf8');
  const clear = source.slice(source.indexOf('  function clearRemoteItems()'), source.indexOf('  function connectWebSocket()'));
  const hydrate = source.slice(source.indexOf('  async function fetchInitialState()'), source.indexOf('  // ─── Keepalive'));
  const state = { fetch, console, connected: true, settings: { canView: true },
    historyRequest: 0, historyRevision: 0, serverIp: '127.0.0.1', serverPort: '8443', authToken: 'test',
    clipboardItems: [{ content: 'old secret' }], fileItems: [{ name: 'old.txt' }],
    releaseItem() {}, renderClipboardList() {}, renderFilesList() {},
    FilePreview: { closeAll() { state.previewsClosed = true; } },
  };
  state.addClipboardItem = item => state.clipboardItems.push(item);
  state.addFileItem = item => state.fileItems.push(item);
  vm.createContext(state);
  vm.runInContext(clear + hydrate, state);
  return state;
}

test('denied history and file responses clear previously visible content', async () => {
  for (const status of [401, 403]) {
    for (const denyFiles of [false, true]) {
      const state = phone(async url => denyFiles && url.endsWith('/api/history')
        ? { ok: true, json: async () => [{ content: 'history' }] } : { ok: false, status });
      await state.fetchInitialState();
      assert.equal(state.clipboardItems.length, 0);
      assert.equal(state.fileItems.length, 0);
      assert.equal(state.previewsClosed, true);
    }
  }
});

test('an in-flight history response cannot repopulate content after access loss', async () => {
  let respond;
  const state = phone(() => new Promise(resolve => { respond = resolve; }));
  const request = state.fetchInitialState();
  state.clearRemoteItems(); state.settings.canView = false;
  respond({ ok: true, json: async () => [{ content: 'late secret' }] });
  await request;
  assert.equal(state.clipboardItems.length, 0);
  assert.equal(state.fileItems.length, 0);
});

test('a delayed denied response cannot erase a newer authorized refresh', async () => {
  let respond, calls = 0;
  const state = phone(() => ++calls === 1 ? new Promise(resolve => { respond = resolve; })
    : Promise.resolve({ ok: true, json: async () => [] }));
  const first = state.fetchInitialState();
  await state.fetchInitialState();
  state.clipboardItems.push({ content: 'current' });
  respond({ ok: false, status: 403 });
  await first;
  assert.equal(state.clipboardItems[0].content, 'current');
});

// Run one part of the production script against stand-ins for the browser APIs it uses.
function run(from, to, state) {
  const source = fs.readFileSync(path.join(__dirname, '../src/pwa/app.js'), 'utf8');
  state.toasts = []; state.showToast = message => state.toasts.push(message);
  vm.createContext(state);
  vm.runInContext(source.slice(source.indexOf(from), source.indexOf(to)), state);
  return state;
}

test('closing the share sheet does not download the file, but a failed share still does', async () => {
  for (const [name, downloads] of [['AbortError', 0], ['NotAllowedError', 1]]) {
    let clicks = 0;
    const state = run('  async function downloadFile(', '  function addClipboardItem(', { console, Blob, File, authToken: 'test',
      fetch: async () => ({ ok: true, json: async () => ({ url: '/api/download/x' }), blob: async () => new Blob(['x']) }),
      navigator: { canShare: () => true, share: async () => { throw new DOMException('no', name); } },
      document: { createElement: () => ({ style: {}, click() { clicks++; } }), body: { appendChild() {}, removeChild() {} } } });
    await state.downloadFile({ id: '1', name: 'note.txt', size: 1 });
    assert.equal(clicks, downloads, name);
  }
});

test('a bad pairing code keeps an already paired phone connected', async () => {
  const storage = (values = {}) => ({ getItem: key => values[key] ?? null, setItem(key, value) { values[key] = value; }, removeItem(key) { delete values[key]; } });
  for (const token of ['valid', '']) {
    const localStorage = storage({ quickclip_device_token: token }), sessionStorage = storage();
    const state = run('  async function loadConnectionInfo()', '  function clearRemoteItems()', { console, URLSearchParams, localStorage, sessionStorage,
      overlayStatus: {}, QuickClipDevice: { currentDeviceLabel: () => 'Phone' },
      window: { location: { hash: '#invitation=old', hostname: '127.0.0.1', port: '8443', pathname: '/' }, history: { replaceState() {} } },
      fetch: async () => ({ ok: false, status: 401, json: async () => ({ error: 'Pairing code expired' }) }) });
    assert.equal(await state.loadConnectionInfo(), Boolean(token));
    assert.equal(localStorage.getItem('quickclip_device_token'), token);
    assert.equal(sessionStorage.getItem('quickclip_pending_invitation'), null);
    assert.deepEqual([...state.toasts, state.overlayStatus.textContent].filter(Boolean), ['Pairing code expired']);
  }
});

test('returning to the page reconnects at once without disturbing a live or pending connection', () => {
  const check = (values) => {
    const calls = [];
    const state = run('  function checkConnectionNow()', '  function updateConnectionUI(', { WebSocket: { CONNECTING: 0 }, clearTimeout() {},
      document: { hidden: false }, authToken: 'test', connected: false, ws: null, reconnectTimer: 1, reconnectDelay: 30000,
      connectWebSocket: () => calls.push('connect'), sendPing: () => calls.push('ping'), ...values });
    state.checkConnectionNow();
    return [calls.join(), state.reconnectDelay];
  };
  assert.deepEqual(check({}), ['connect', 1000]);
  assert.deepEqual(check({ connected: true }), ['ping', 30000]);
  assert.deepEqual(check({ ws: { readyState: 0 } }), ['', 30000]);
  assert.deepEqual(check({ document: { hidden: true } }), ['', 30000]);
  assert.deepEqual(check({ authToken: '' }), ['', 30000]);
});

test('files over the upload limit are refused before any data is sent', async () => {
  let sent = 0;
  const classList = { add() {}, remove() {} };
  const state = run('  const MAX_UPLOAD_BYTES', '  async function downloadFile(', { console, setTimeout: () => 0, clearTimeout() {}, FormData: class { append() {} },
    serverIp: '127.0.0.1', serverPort: '8443', authToken: 'test', uploadInProgress: false, btnSendFile: {}, uploadFilename: {}, uploadPercent: {}, uploadBarFill: { style: {} }, uploadProgress: { classList },
    XMLHttpRequest: class { constructor() { this.upload = {}; } open() {} setRequestHeader() {} send() { sent++; } } });
  const limit = 500 * 1024 * 1024;
  await state.uploadFile({ name: 'big.mov', size: limit + 1 });
  assert.equal(sent, 0);
  assert.equal(state.uploadInProgress, false, 'the next upload is not blocked');
  assert.match(state.toasts[0], /500 MB limit/);
  await state.uploadFile({ name: 'fits.mov', size: limit });
  assert.equal(sent, 1);
});

test('paired devices are named after the device and browser', () => {
  const { deviceLabel } = require('../src/pwa/device-label');
  const ua = {
    iPhoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    iPhoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1',
    iPhoneEdge: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/130.0.2849.80 Mobile/15E148 Safari/605.1.15',
    iPhoneFirefox: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/132.0 Mobile/15E148 Safari/605.1.15',
    iPadOS: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
    samsung: 'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
    windowsEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
  };
  assert.equal(deviceLabel({ userAgent: ua.iPhoneSafari }), 'iPhone · Safari');
  assert.equal(deviceLabel({ userAgent: ua.iPhoneSafari, standalone: true }), 'iPhone · Home Screen app');
  assert.equal(deviceLabel({ userAgent: ua.iPhoneChrome }), 'iPhone · Chrome');
  assert.equal(deviceLabel({ userAgent: ua.iPhoneEdge }), 'iPhone · Edge');
  assert.equal(deviceLabel({ userAgent: ua.iPhoneFirefox }), 'iPhone · Firefox');
  assert.equal(deviceLabel({ userAgent: ua.iPadOS, maxTouchPoints: 5 }), 'iPad · Safari');
  assert.equal(deviceLabel({ userAgent: ua.iPadOS, maxTouchPoints: 0 }), 'Mac · Safari');
  assert.equal(deviceLabel({ userAgent: ua.android }), 'Android phone · Chrome');
  assert.equal(deviceLabel({ userAgent: ua.samsung }), 'Android phone · Samsung Internet');
  assert.equal(deviceLabel({ userAgent: ua.windowsEdge }), 'Windows PC · Edge');
  assert.equal(deviceLabel({}), 'Device · Browser');
});
