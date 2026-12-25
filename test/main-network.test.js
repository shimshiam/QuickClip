'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { load, temporary } = require('./helpers');
const { atomicJSON } = require('../src/main/storage');

async function bootApp(root, getInterfaces, hostname = 'My-PC') {
  const app = new EventEmitter(), ipc = new Map(), errors = [], certs = [], sent = [], balloons = [], mdns = [], rebinds = [];
  const powerMonitor = new EventEmitter();
  let controls, certIP, serverOptions, mdnsArgs, windowOptions, checkNetwork, failRebind = false, failSave = false, relaunches = 0, quits = 0;
  app.disableHardwareAcceleration = () => {};
  app.requestSingleInstanceLock = () => true;
  app.getPath = () => root;
  app.relaunch = () => { relaunches++; };
  app.quit = () => { quits++; app.emit('before-quit'); };
  class Window extends EventEmitter {
    constructor(options) { super(); windowOptions = options; this.webContents = new EventEmitter(); this.webContents.send = (...args) => sent.push(args); }
    loadFile() {}
    isDestroyed() { return false; }
  }
  const network = load('src/main/network.js', { os: { networkInterfaces: getInterfaces, hostname: () => hostname } });
  load('src/main/main.js', {
    electron: { app, powerMonitor, BrowserWindow: Window, ipcMain: { handle: (key, fn) => ipc.set(key, fn) }, dialog: { showErrorBox: (_title, message) => errors.push(message) } },
    './network': { ...network, generateQRCode: async (url, token) => `${url}#${token}`, startMDNS: (...args) => { mdnsArgs = args; mdns.push(args[1]); }, stopMDNS() { mdns.push('stop'); } },
    './certificates': { generateCertificates: async (_root, ip, name) => { certIP = ip; certs.push(ip); return { ip, name }; } },
    './storage': { migrateData: () => root, atomicJSON: (file, value) => { if (failSave) throw new Error('Disk full'); atomicJSON(file, value); } },
    './clipboard-monitor': { configure() {}, startMonitoring() {}, stopMonitoring() {}, clearHistory() {}, onClipboardChange() {} },
    './file-manager': { createFileManager: () => ({}) },
    './tray': { createTray: (_window, _icon, value) => { controls = value; }, showBalloon: (_title, text) => balloons.push(text), onPauseToggle() {} },
    './server': { createServer(_cert, options) {
      serverOptions = options;
      const httpsServer = new EventEmitter(); httpsServer.close = () => {}; httpsServer.listening = true;
      setImmediate(() => httpsServer.emit('listening'));
      return { httpsServer, wss: { clients: [], close() {} }, async rebind(cert, next) {
        httpsServer.listening = !failRebind;
        if (failRebind) throw new Error('listen EADDRINUSE');
        rebinds.push({ certIP: cert.ip, certName: cert.name, host: next.host, hostnames: [...next.hostnames] });
      } };
    }, getConnectedDevices: () => [], onDeviceConnect() {}, onDeviceDisconnect() {}, onFileReceived() {} },
  }, { process, setInterval: (fn, ms) => { if (ms === 5000) checkNetwork = fn; return { unref() {} }; } });
  await app.listeners('ready')[0]();
  return { app, controls, ipc, errors, certs, sent, balloons, mdns, rebinds, powerMonitor, check: () => checkNetwork(), failRebind: (value) => { failRebind = value; }, certIP, serverOptions, mdnsArgs, windowOptions, fail: () => { failSave = true; },
    get relaunches() { return relaunches; }, get quits() { return quits; } };
}

test('network override persists, restarts, and updates certificate, server and pairing together', async (t) => {
  const root = temporary(t);
  const configPath = path.join(root, 'config.json');
  atomicJSON(configPath, { token: 'preserved-token', settings: { maxHistory: 17 } });
  let interfaces = { Ethernet: [{ address: '192.168.1.10', family: 'IPv4' }], VPN: [{ address: '10.8.0.2', family: 'IPv4' }] };
  const boot = () => bootApp(root, () => interfaces);
  const first = await boot();
  assert.equal(first.certIP, '192.168.1.10');
  first.controls.select({ name: 'VPN', address: '10.8.0.2' });
  assert.equal(first.relaunches, 1);
  assert.equal(first.quits, 1);
  assert.equal(JSON.parse(fs.readFileSync(configPath)).token, 'preserved-token');
  const second = await boot();
  assert.equal(second.certIP, '10.8.0.2');
  assert.equal(second.serverOptions.hostnames[0], second.certIP);
  assert.equal(second.serverOptions.host, second.certIP, 'listens only on the selected adapter');
  assert.deepEqual([...second.mdnsArgs], [8443, second.certIP], 'advertises only on the selected adapter');
  assert.equal(second.windowOptions.webPreferences.sandbox, true);
  assert.equal(second.windowOptions.webPreferences.contextIsolation, true);
  assert.equal(second.windowOptions.webPreferences.nodeIntegration, false);
  // Every web contents is denied new windows, navigation, webviews and device permissions.
  const contents = new EventEmitter(); let openHandler, requestHandler, checkHandler;
  contents.setWindowOpenHandler = (fn) => { openHandler = fn; };
  contents.session = { setPermissionRequestHandler: (fn) => { requestHandler = fn; }, setPermissionCheckHandler: (fn) => { checkHandler = fn; } };
  second.app.emit('web-contents-created', {}, contents);
  assert.equal(openHandler({ url: 'https://evil.example' }).action, 'deny');
  let prevented = 0;
  contents.emit('will-navigate', { preventDefault: () => { prevented++; } }, 'https://evil.example');
  contents.emit('will-attach-webview', { preventDefault: () => { prevented++; } });
  assert.equal(prevented, 2);
  const granted = (permission) => new Promise((resolve) => requestHandler(null, permission, resolve));
  for (const permission of ['media', 'geolocation', 'notifications', 'openExternal', 'clipboard-read']) assert.equal(await granted(permission), false, permission);
  assert.equal(await granted('clipboard-sanitized-write'), true);
  assert.equal(checkHandler(null, 'media'), false);
  assert.equal(second.ipc.get('get-status')().ip, second.certIP);
  const pairing = await second.ipc.get('get-qr-code')();
  assert.equal(pairing.split('#')[0], 'https://10.8.0.2:8443', 'a VPN does not carry .local lookups');
  assert.match(pairing.split('#')[1], /^[a-f0-9]{64}$/);
  assert.equal(second.ipc.get('get-settings')().maxHistory, 17);
  second.controls.select({ name: 'VPN', address: '10.8.0.2' });
  assert.equal(second.relaunches, 0);
  second.controls.select({ name: 'VPN', address: '10.8.0.99' });
  assert.match(second.errors.pop(), /no longer available/);
  assert.equal(second.relaunches, 0);
  second.fail(); second.controls.select(null);
  assert.match(second.errors.pop(), /Disk full/);
  assert.equal(second.relaunches, 0);
  assert.equal(second.controls.getState().preferred.name, 'VPN');
  assert.equal(JSON.parse(fs.readFileSync(configPath)).networkInterface.name, 'VPN');
  interfaces.VPN[0].address = '10.8.0.5';
  const renewed = await boot();
  assert.equal(renewed.certIP, '10.8.0.5');
  delete interfaces.VPN;
  const missing = await boot();
  assert.equal(missing.certIP, '192.168.1.10');
  assert.equal(missing.controls.getState().preferred.name, 'VPN');
  missing.controls.select(null);
  assert.equal(missing.relaunches, 1);
  const automatic = await boot();
  assert.equal(automatic.controls.getState().preferred, null);
  assert.equal(automatic.certIP, '192.168.1.10');
});

const lan = (address) => [{ address, family: 'IPv4' }];
function networkRoot(t, config = {}) {
  const root = temporary(t);
  atomicJSON(path.join(root, 'config.json'), { settings: {}, ...config });
  return root;
}

test('an address change moves the certificate, server, mDNS, footer and QR without a restart', async (t) => {
  let interfaces = { 'Wi-Fi': lan('192.168.1.10') };
  const app = await bootApp(networkRoot(t), () => interfaces);
  const oldCode = (await app.ipc.get('get-qr-code')()).split('#')[1];
  await app.check(); await app.check();
  assert.equal(app.rebinds.length, 0, 'a stable address is left alone');
  interfaces = { 'Wi-Fi': lan('192.168.1.55') };
  await app.check();
  assert.equal(app.rebinds.length, 0, 'waits for a second check to agree');
  await app.check();
  assert.deepEqual(app.rebinds, [{ certIP: '192.168.1.55', certName: 'my-pc.local', host: '192.168.1.55', hostnames: ['192.168.1.55', '127.0.0.1', 'localhost', 'my-pc.local'] }]);
  assert.deepEqual(app.mdns, ['192.168.1.10', 'stop', '192.168.1.55']);
  assert.deepEqual(app.sent.filter(([name]) => name === 'network-change'), [['network-change', true]]);
  const status = app.ipc.get('get-status')();
  assert.equal(status.ip, '192.168.1.55');
  assert.equal(status.serverUrl, 'https://my-pc.local:8443');
  assert.equal(status.adapterName, 'Wi-Fi');
  assert.equal(app.serverOptions.devices.pair(oldCode, 'Phone'), null, 'the old code stops working');
  assert.match(await app.ipc.get('get-qr-code')(), /^https:\/\/my-pc\.local:8443#/);
  assert.match(await app.ipc.get('get-qr-code')({}, true), /^https:\/\/192\.168\.1\.55:8443#/, 'pairing by IP address');
  assert.match(app.balloons.join(), /192\.168\.1\.55/);
  await app.check(); await app.check();
  assert.equal(app.rebinds.length, 1);
  assert.equal(app.relaunches, 0);
});

test('a PC name that cannot be a .local name leaves pairing on the IP address', async (t) => {
  const app = await bootApp(networkRoot(t), () => ({ 'Wi-Fi': lan('192.168.1.10') }), 'my_pc');
  assert.deepEqual([...app.serverOptions.hostnames], ['192.168.1.10', '127.0.0.1', 'localhost']);
  assert.equal(app.ipc.get('get-status')().serverUrl, 'https://192.168.1.10:8443');
  assert.match(await app.ipc.get('get-qr-code')(), /^https:\/\/192\.168\.1\.10:8443#/);
});

test('a lost network goes offline and the same address returns with no new certificate or code', async (t) => {
  const wifi = { 'Wi-Fi': lan('192.168.1.10') }, virtual = { 'vEthernet (WSL)': lan('172.20.0.1') };
  let interfaces = { ...wifi, ...virtual };
  const app = await bootApp(networkRoot(t), () => interfaces);
  const code = (await app.ipc.get('get-qr-code')()).split('#')[1];
  interfaces = virtual;
  await app.check(); await app.check();
  assert.deepEqual(app.rebinds.map((entry) => entry.host), ['127.0.0.1'], 'does not move to a virtual adapter');
  assert.equal(app.ipc.get('get-status')().ip, '127.0.0.1');
  interfaces = { ...wifi, ...virtual };
  await app.check(); await app.check();
  assert.equal(app.rebinds.at(-1).host, '192.168.1.10');
  assert.equal(app.ipc.get('get-status')().ip, '192.168.1.10');
  assert.deepEqual(app.certs, ['192.168.1.10']);
  assert.deepEqual(app.balloons, []);
  assert.ok(app.sent.every(([name, moved]) => name !== 'network-change' || moved === false));
  assert.ok(app.serverOptions.devices.pair(code, 'Phone'), 'the code on screen still works');
});

test('a flapping adapter never moves the server, and a brief drop only reopens the same address', async (t) => {
  const up = { 'Wi-Fi': lan('192.168.1.10') };
  let interfaces = up;
  const app = await bootApp(networkRoot(t), () => interfaces);
  for (let i = 0; i < 6; i++) { interfaces = i % 2 ? up : {}; await app.check(); }
  assert.equal(app.rebinds.length, 0);
  await app.check(); await app.check();
  assert.deepEqual(app.rebinds.map((entry) => entry.host), ['192.168.1.10']);
  assert.deepEqual(app.certs, ['192.168.1.10']);
  assert.deepEqual(app.balloons, []);
});

test('starting offline recovers when a network appears', async (t) => {
  let interfaces = {};
  const app = await bootApp(networkRoot(t), () => interfaces);
  assert.equal(app.serverOptions.host, '127.0.0.1');
  await app.check(); await app.check();
  assert.equal(app.rebinds.length, 0);
  interfaces = { 'Wi-Fi': lan('192.168.1.10') };
  await app.check(); await app.check();
  assert.deepEqual(app.rebinds.map((entry) => [entry.certIP, entry.host]), [['192.168.1.10', '192.168.1.10']]);
  assert.equal(app.mdnsArgs[1], '127.0.0.1', 'startup skipped mDNS');
  assert.equal(app.mdns.at(-1), '192.168.1.10');
  assert.equal(app.ipc.get('get-status')().ip, '192.168.1.10');
});

test('resume reopens the same address, and a failed move is retried until it works', async (t) => {
  let interfaces = { 'Wi-Fi': lan('192.168.1.10') };
  const app = await bootApp(networkRoot(t), () => interfaces);
  app.powerMonitor.emit('resume');
  await app.check();
  assert.deepEqual(app.rebinds.map((entry) => entry.host), ['192.168.1.10']);
  assert.deepEqual(app.certs, ['192.168.1.10']);
  interfaces = { 'Wi-Fi': lan('192.168.1.55') };
  app.failRebind(true);
  await app.check(); await app.check(); await app.check();
  assert.equal(app.rebinds.length, 1);
  app.failRebind(false);
  await app.check();
  assert.equal(app.rebinds.at(-1).host, '192.168.1.55');
  assert.deepEqual(app.certs, ['192.168.1.10', '192.168.1.55'], 'retries reuse the new certificate');
  app.app.emit('before-quit');
  interfaces = { 'Wi-Fi': lan('192.168.1.60') };
  await app.check(); await app.check();
  assert.equal(app.rebinds.length, 2, 'nothing moves while quitting');
});

test('a manually chosen adapter is followed, left when it disappears, and taken back when it returns', async (t) => {
  const ethernet = { Ethernet: lan('192.168.1.3') };
  let interfaces = { ...ethernet, VPN: lan('10.8.0.2') };
  const app = await bootApp(networkRoot(t, { networkInterface: { name: 'VPN', address: '10.8.0.2' } }), () => interfaces);
  for (const [next, expected] of [[{ ...ethernet, VPN: lan('10.8.0.7') }, '10.8.0.7'], [ethernet, '192.168.1.3'], [{ ...ethernet, VPN: lan('10.8.0.7') }, '10.8.0.7']]) {
    interfaces = next;
    await app.check(); await app.check();
    assert.equal(app.ipc.get('get-status')().ip, expected);
  }
  assert.equal(app.controls.getState().preferred.name, 'VPN');
});
