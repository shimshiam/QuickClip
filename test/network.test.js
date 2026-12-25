'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { load } = require('./helpers');

const address = (value, extra = {}) => ({ address: value, family: 'IPv4', internal: false, ...extra });
function network(interfaces) {
  return load('src/main/network.js', { os: { networkInterfaces: () => interfaces } });
}

test('LAN wins over virtual adapters, VPNs, CGNAT and link-local regardless of enumeration order', () => {
  for (const name of ['vEthernet (WSL)', 'Docker', 'VMware Network Adapter VMnet8', 'VirtualBox Host-Only', 'Tailscale', 'ZeroTier One', 'WireGuard Tunnel', 'OpenVPN TAP']) {
    for (const lan of ['192.168.1.42', '10.0.0.42', '172.20.0.42']) {
      const interfaces = { [name]: [address('192.168.163.1')], 'Wi-Fi': [address(lan)] };
      assert.equal(network(interfaces).getLocalIP(), lan, name);
      assert.equal(network(Object.fromEntries(Object.entries(interfaces).reverse())).getLocalIP(), lan, name);
    }
  }
  assert.equal(network({ Ethernet: [address('169.254.2.1')], mesh: [address('100.64.1.1')], LAN: [address('172.16.0.5')] }).getLocalIP(), '172.16.0.5');
  assert.equal(network({ Docker: [address('10.0.0.1')], Ethernet: [address('203.0.113.2')] }).getLocalIP(), '203.0.113.2');
});

test('filters unusable addresses, handles numeric families, and keeps a deterministic fallback', () => {
  const interfaces = { empty: undefined, loopback: [address('127.0.0.1'), address('10.1.1.1', { internal: true })],
    invalid: [address('bad'), address('0.0.0.0'), address('224.1.1.1'), address('::1', { family: 'IPv6' })],
    'Wi-Fi': [address('192.168.0.2', { family: 4 }), address('192.168.0.2')], Ethernet: [address('192.168.0.3')] };
  const api = network(interfaces);
  assert.equal(api.getNetworkInterfaces().length, 2);
  assert.equal(api.getLocalIP(), network(Object.fromEntries(Object.entries(interfaces).reverse())).getLocalIP());
  assert.equal(network({}).getLocalIP(), '127.0.0.1');
  assert.equal(network({ VPN: [address('10.8.0.2')] }).getLocalIP(), '10.8.0.2');
  assert.equal(network({ Ethernet: [address('169.254.1.2')] }).getLocalIP(), '169.254.1.2');
  const failed = load('src/main/network.js', { os: { networkInterfaces() { throw new Error('enumeration failed'); } } });
  assert.equal(failed.getLocalIP(), '127.0.0.1');
});

test('the .local name follows the PC name, and an unusable PC name gives none', () => {
  const name = (hostname) => load('src/main/network.js', { os: { hostname: () => hostname } }).getLocalName();
  assert.equal(name('DESKTOP-AB12'), 'desktop-ab12.local');
  assert.equal(name('a'.repeat(63)), 'a'.repeat(63) + '.local');
  for (const bad of ['', 'my_pc', 'my pc', '-pc', 'pc-', 'pc.example.com', 'büro', 'a'.repeat(64)]) assert.equal(name(bad), '', bad);
});

test('manual override can select a VPN, follow DHCP, and fall back when unavailable', () => {
  const api = network({ Ethernet: [address('192.168.1.3')], VPN: [address('10.8.0.3'), address('10.8.0.4')] });
  assert.equal(api.getLocalIP({ name: 'VPN', address: '10.8.0.4' }), '10.8.0.4');
  assert.equal(api.getLocalIP({ name: 'VPN', address: '10.8.0.2' }), '10.8.0.3');
  assert.equal(api.getLocalIP({ name: 'Missing', address: '10.8.0.2' }), '192.168.1.3');
  assert.equal(api.getLocalIP(null), '192.168.1.3');
});

test('a running server keeps its address among equals and never drifts to an adapter nobody chose', () => {
  const wifi = { name: 'Wi-Fi', address: '192.168.1.42' };
  const follow = (interfaces, preferred, last) => network(interfaces).followNetwork(preferred, last)?.address;
  assert.equal(follow({ 'Wi-Fi': [address('192.168.1.42')], Ethernet: [address('192.168.1.7')] }, null, wifi), '192.168.1.42', 'an equal adapter is ignored');
  assert.equal(follow({ 'Wi-Fi': [address('192.168.1.42')], Ethernet: [address('192.168.1.7')] }, { name: 'Ethernet', address: '192.168.1.7' }, wifi), '192.168.1.7', 'the chosen adapter wins');
  assert.equal(follow({ Ethernet: [address('192.168.1.7')] }, null, wifi), '192.168.1.7');
  assert.equal(follow({ 'Wi-Fi': [address('169.254.9.9')], Ethernet: [address('192.168.1.7')] }, null, { name: 'Wi-Fi', address: '169.254.9.9' }), '192.168.1.7', 'a real LAN replaces link-local');
  assert.equal(follow({ Tailscale: [address('100.64.1.1')] }, null, wifi), undefined, 'a lost LAN is offline');
  assert.equal(follow({ Tailscale: [address('100.64.1.1')] }, null, null), '100.64.1.1', 'as at startup');
  assert.equal(follow({ Tailscale: [address('100.64.1.2')] }, null, { name: 'Tailscale', address: '100.64.1.1' }), '100.64.1.2');
  assert.equal(follow({}, null, wifi), undefined);
});

test('tray exposes automatic and manual choices and refreshes unavailable adapters', () => {
  let tray, template, selection;
  let state = { candidates: [{ name: 'Wi-Fi', address: '192.168.1.3' }, { name: 'VPN & Mesh', address: '10.8.0.4' }], preferred: null, activeIP: '192.168.1.3' };
  class Tray extends EventEmitter {
    constructor() { super(); tray = this; }
    setToolTip() {} setContextMenu(menu) { template = menu; }
  }
  const api = load('src/main/tray.js', { electron: { app: new EventEmitter(), Tray, Menu: { buildFromTemplate: (menu) => menu },
    nativeImage: { createFromPath: () => ({ isEmpty: () => false }) } } });
  api.createTray(null, '', { getState: () => state, select: (value) => { selection = value; } });
  const choices = () => template.find((item) => item.label === 'Network Interface').submenu;
  assert.equal(choices().find((item) => item.label === 'Automatic').checked, true);
  choices().find((item) => item.label?.startsWith('VPN')).click();
  assert.equal(selection.name, 'VPN & Mesh');
  state = { ...state, preferred: selection, candidates: [state.candidates[0]] };
  tray.emit('right-click');
  assert.equal(choices().find((item) => item.label?.includes('unavailable')).checked, true);
  choices().find((item) => item.label === 'Automatic').click();
  assert.equal(selection, null);
});

test('mDNS advertises only on the selected adapter and never on loopback', () => {
  const created = [];
  class Bonjour { constructor(options) { created.push(options); } publish() { return { stop() {} }; } destroy() {} }
  const network = load('src/main/network.js', { 'bonjour-service': { Bonjour } });
  network.startMDNS(8443, '127.0.0.1');
  network.startMDNS(8443, undefined);
  assert.equal(created.length, 0);
  network.startMDNS(8443, '192.168.1.10');
  assert.deepEqual(created.map((options) => options.interface), ['192.168.1.10']);
  network.stopMDNS();
});

test('the mDNS announcement contains only the selected address', () => {
  const { Service } = require('bonjour-service');
  let service;
  class Bonjour { publish(config) { service = new Service(config); return service; } destroy() {} }
  const network = load('src/main/network.js', { 'bonjour-service': { Bonjour } });
  network.startMDNS(8443, '192.168.1.10');
  const addresses = service.records().filter((record) => ['A', 'AAAA'].includes(record.type));
  assert.deepEqual(addresses.map((record) => `${record.type} ${record.data}`), ['A 192.168.1.10']);
  assert.ok(service.records().some((record) => record.type === 'SRV'), 'service records remain');
  assert.equal(service.name, `QuickClip (${require('node:os').hostname().slice(0, 40)})`, 'two PCs do not share a name');
  network.stopMDNS();
});

test('mDNS passes an error callback, handles socket errors, and stops service before destroying', () => {
  let errorCb, socketErrHandler, stopCb, destroyed = false;
  class Bonjour {
    constructor(_options, onError) {
      errorCb = onError;
      this.server = { mdns: { on: (event, fn) => { if (event === 'error') socketErrHandler = fn; } } };
    }
    publish() {
      return {
        records: () => [],
        RecordA: () => ({ type: 'A', data: '192.168.1.10' }),
        stop: (cb) => { stopCb = cb; },
      };
    }
    destroy() { destroyed = true; }
  }
  const network = load('src/main/network.js', { 'bonjour-service': { Bonjour } });
  network.startMDNS(8443, '192.168.1.10');
  assert.equal(typeof errorCb, 'function');
  assert.equal(typeof socketErrHandler, 'function');
  assert.doesNotThrow(() => errorCb(new Error('network down')));
  assert.doesNotThrow(() => socketErrHandler(new Error('EHOSTUNREACH')));
  network.stopMDNS();
  assert.equal(destroyed, false, 'waits for stop goodbye packet before destroying');
  stopCb();
  assert.equal(destroyed, true);
});
