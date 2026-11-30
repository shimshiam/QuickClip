'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { load } = require('./helpers');

test('tray recreation and quit remove native icons and retain a stable identity', () => {
  const app = new EventEmitter(), icons = [];
  let failMenu = false;
  class Tray extends EventEmitter {
    constructor(icon, guid) { super(); this.guid = guid; this.destroyed = false; icons.push(this); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
    setToolTip() {}
    setContextMenu() { if (failMenu) throw new Error('Menu failed'); }
  }
  const api = load('src/main/tray.js', { electron: { app, Tray,
    Menu: { buildFromTemplate: value => value }, nativeImage: { createFromPath: () => ({ isEmpty: () => false }) } } });
  const first = api.createTray(null, 'icon.png');
  assert.equal(api.hasTray(), true);
  const second = api.createTray(null, 'icon.png');
  assert.equal(first.isDestroyed(), true);
  assert.equal(second.isDestroyed(), false);
  assert.equal(first.guid, second.guid);
  assert.match(first.guid, /^[a-f0-9-]{36}$/);
  assert.equal(app.listenerCount('before-quit'), 1);
  app.emit('before-quit');
  assert.equal(second.isDestroyed(), true);
  assert.equal(api.hasTray(), false);
  failMenu = true;
  assert.equal(api.createTray(null, 'icon.png'), null);
  assert.equal(api.hasTray(), false);
  assert.equal(icons.at(-1).isDestroyed(), true);
  assert.equal(icons.filter(icon => !icon.isDestroyed()).length, 0);
});

test('tray GUID isolates different executable paths, omits GUID for portable runs, and restores minimized windows', () => {
  const app = new EventEmitter(), icons = [];
  class Tray extends EventEmitter {
    constructor(icon, guid) { super(); this.guid = guid; this.destroyed = false; icons.push(this); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
    setToolTip() {}
    setContextMenu() {}
  }
  const api = load('src/main/tray.js', { electron: { app, Tray,
    Menu: { buildFromTemplate: value => value }, nativeImage: { createFromPath: () => ({ isEmpty: () => false }) } } });
  const devGuid = api.trayGuid('D:\\VSCode\\QuickClip\\node_modules\\electron\\dist\\electron.exe', 'win32');
  const installedGuid = api.trayGuid('C:\\Users\\user\\AppData\\Local\\Programs\\quickclip\\QuickClip.exe', 'win32');
  const installedUpperGuid = api.trayGuid('c:\\users\\user\\appdata\\local\\programs\\quickclip\\quickclip.exe', 'win32');
  assert.notEqual(devGuid, installedGuid);
  assert.equal(installedGuid, installedUpperGuid);
  assert.match(installedGuid, /^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);

  const prevPortable = process.env.PORTABLE_EXECUTABLE_FILE;
  try {
    process.env.PORTABLE_EXECUTABLE_FILE = 'D:\\QuickClip.exe';
    const portableTray = api.createTray(null, 'icon.png');
    assert.equal(portableTray.guid, undefined);
  } finally {
    if (prevPortable === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE;
    else process.env.PORTABLE_EXECUTABLE_FILE = prevPortable;
  }

  let restored = 0, shown = 0, focused = 0, hidden = 0, visible = true, minimized = true;
  const win = {
    isDestroyed: () => false,
    isVisible: () => visible,
    isMinimized: () => minimized,
    restore: () => { restored++; minimized = false; },
    show: () => { shown++; visible = true; },
    focus: () => { focused++; },
    hide: () => { hidden++; visible = false; },
  };
  const created = api.createTray(win, 'icon.png');
  created.emit('click');
  assert.equal(restored, 1);
  assert.equal(shown, 1);
  assert.equal(focused, 1);
  assert.equal(hidden, 0);
  created.emit('click');
  assert.equal(hidden, 1);
});
