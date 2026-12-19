'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load, temporary } = require('./helpers');
const { createPolicy } = require('../src/main/settings');
const FileFilters = require('../src/renderer/file-filters');

const fakeElectron = () => ({ shell: { openPath: async () => '', showItemInFolder() {} } });

test('deleteFiles removes multiple files in a single index write and reports freed bytes', (t) => {
  const root = temporary(t);
  let indexWrites = 0;
  const realStorage = require('../src/main/storage');
  const manager = load('src/main/file-manager.js', {
    electron: fakeElectron(),
    './storage': {
      ...realStorage,
      atomicJSON(target, data) {
        if (target.endsWith('index.json')) indexWrites += 1;
        return realStorage.atomicJSON(target, data);
      },
    },
  }).createFileManager(root);

  const a = manager.saveFile(Buffer.alloc(1024, 1), 'alpha.txt');
  const b = manager.saveFile(Buffer.alloc(2048, 2), 'beta.png');
  const c = manager.saveFile(Buffer.alloc(512, 3), 'keep.pdf');
  indexWrites = 0;

  const result = manager.deleteFiles([a.id, b.id, a.id, 'nonexistent-id', '']);
  assert.equal(indexWrites, 1, 'batch delete should persist index.json once');
  assert.equal(result.deletedCount, 2);
  assert.deepEqual([...result.deleted].sort(), [a.id, b.id].sort());
  assert.equal(result.freedBytes, 3072);
  assert.equal(result.failed.length, 0);
  assert.equal(fs.existsSync(a.path), false);
  assert.equal(fs.existsSync(b.path), false);
  assert.equal(fs.existsSync(c.path), true);
  assert.equal(manager.listFiles().length, 1);
  assert.equal(manager.listFiles()[0].id, c.id);

  assert.throws(() => manager.deleteFiles('not-an-array'), /Invalid file ID list/);
});

test('deleteFiles preserves locked files for retry while deleting unlocked files', (t) => {
  const root = temporary(t);
  let lockedPath = null;
  const manager = load('src/main/file-manager.js', {
    electron: fakeElectron(),
    fs: {
      ...fs,
      unlinkSync(target) {
        if (target === lockedPath) {
          const err = new Error('EBUSY: resource busy or locked');
          err.code = 'EBUSY';
          throw err;
        }
        return fs.unlinkSync(target);
      },
    },
  }).createFileManager(root);

  const ok1 = manager.saveFile(Buffer.from('one'), 'one.txt');
  const busy = manager.saveFile(Buffer.from('two-locked'), 'locked.pdf');
  const ok2 = manager.saveFile(Buffer.from('three'), 'three.txt');
  lockedPath = busy.path;

  const result = manager.deleteFiles([ok1.id, busy.id, ok2.id]);
  assert.equal(result.deletedCount, 2);
  assert.equal(result.freedBytes, 8);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].id, busy.id);
  assert.equal(result.failed[0].name, 'locked.pdf');
  assert.match(result.failed[0].error, /EBUSY/);

  assert.equal(fs.existsSync(ok1.path), false);
  assert.equal(fs.existsSync(ok2.path), false);
  assert.equal(fs.existsSync(busy.path), true);
  assert.deepEqual(Array.from(manager.listFiles(), (f) => f.id), [busy.id]);

  // Retry succeeds once unlocked.
  lockedPath = null;
  const retry = manager.deleteFiles([busy.id]);
  assert.equal(retry.deletedCount, 1);
  assert.equal(retry.failed.length, 0);
  assert.equal(manager.listFiles().length, 0);
});

test('deleteFiles cleans up missing-on-disk entries and never unlinks paths outside receivedDir', (t) => {
  const root = temporary(t);
  const received = path.join(root, 'received');
  fs.mkdirSync(received, { recursive: true });
  const outsideFile = path.join(root, 'do-not-delete.txt');
  fs.writeFileSync(outsideFile, 'precious');
  const missingPath = path.join(received, 'gone.txt');
  const policy = createPolicy({ fileTtlHours: 24 });
  const now = Date.now();
  fs.writeFileSync(path.join(received, 'index.json'), JSON.stringify([
    { id: 'missing-1', name: 'gone.txt', path: missingPath, size: 100, timestamp: now - 48 * 3600000, origin: 'device' },
    { id: 'unsafe-1', name: 'escape.txt', path: outsideFile, size: 8, timestamp: now, origin: 'desktop' },
  ]));

  const manager = load('src/main/file-manager.js', { electron: fakeElectron() }).createFileManager(root, policy);
  const listed = manager.listFiles();
  assert.equal(listed[0].available, false);
  assert.equal(listed[0].expired, true);
  assert.equal(listed[1].available, false);
  assert.equal(listed[1].expired, false);

  const result = manager.deleteFiles(['missing-1', 'unsafe-1']);
  assert.equal(result.deletedCount, 2);
  assert.equal(manager.listFiles().length, 0);
  assert.equal(fs.existsSync(outsideFile), true, 'file outside receivedDir must never be deleted');
});

test('file-filters categorizes extensions and applies combined search, type, source, status, and size filters', () => {
  const now = Date.parse('2026-11-30T20:00:00Z');
  const HOUR = 3600 * 1000;
  const DAY = 24 * HOUR;
  const MB = 1024 * 1024;

  assert.equal(FileFilters.categorizeFile('IMG_0042.HEIC'), 'images');
  assert.equal(FileFilters.categorizeFile('clip.MOV'), 'media');
  assert.equal(FileFilters.categorizeFile('voice.m4a'), 'media');
  assert.equal(FileFilters.categorizeFile('Report.PDF'), 'documents');
  assert.equal(FileFilters.categorizeFile('bundle.tar.gz'), 'archives');
  assert.equal(FileFilters.categorizeFile('README'), 'other');

  const files = [
    { id: '1', name: 'vacation.heic', size: 3 * MB, timestamp: now - 2 * DAY, origin: 'device', available: true, expired: true },
    { id: '2', name: 'demo.mp4', size: 65 * MB, timestamp: now - 10 * DAY, origin: 'device', available: true, expired: true },
    { id: '3', name: 'notes.pdf', size: 400 * 1024, timestamp: now - 2 * HOUR, origin: 'desktop', available: true, expired: false },
    { id: '4', name: 'backup.zip', size: 15 * MB, timestamp: now - 35 * DAY, available: true, expired: true }, // legacy missing origin -> phone/device
    { id: '5', name: 'missing-photo.png', size: 2 * MB, timestamp: now - 3 * HOUR, origin: 'desktop', available: false, expired: false },
  ];

  assert.equal(FileFilters.hasActiveFilters(FileFilters.defaultFilters()), false);
  assert.equal(FileFilters.hasActiveFilters({ ...FileFilters.defaultFilters(), status: 'expired' }), true);

  assert.deepEqual(
    FileFilters.filterFiles(files, { search: 'photo' }, { now }).map((f) => f.id),
    ['5']
  );
  assert.deepEqual(
    FileFilters.filterFiles(files, { type: 'images' }, { now }).map((f) => f.id),
    ['1', '5']
  );
  assert.deepEqual(
    FileFilters.filterFiles(files, { source: 'desktop' }, { now }).map((f) => f.id),
    ['3', '5']
  );
  assert.deepEqual(
    FileFilters.filterFiles(files, { source: 'device' }, { now }).map((f) => f.id),
    ['1', '2', '4']
  );
  assert.deepEqual(
    FileFilters.filterFiles(files, { status: 'expired' }, { now }).map((f) => f.id),
    ['1', '2', '4']
  );
  assert.deepEqual(
    FileFilters.filterFiles(files, { status: 'active' }, { now }).map((f) => f.id),
    ['3']
  );
  assert.deepEqual(
    FileFilters.filterFiles(files, { status: 'unavailable' }, { now }).map((f) => f.id),
    ['5']
  );
  assert.deepEqual(
    FileFilters.filterFiles(files, { status: 'older-7d' }, { now }).map((f) => f.id),
    ['2', '4']
  );
  assert.deepEqual(
    FileFilters.filterFiles(files, { status: 'older-30d' }, { now }).map((f) => f.id),
    ['4']
  );
  assert.deepEqual(
    FileFilters.filterFiles(files, { size: 'gt-10mb' }, { now }).map((f) => f.id),
    ['2', '4']
  );
  assert.deepEqual(
    FileFilters.filterFiles(files, { size: 'gt-50mb' }, { now }).map((f) => f.id),
    ['2']
  );
  assert.deepEqual(
    FileFilters.filterFiles(files, { size: 'lt-1mb' }, { now }).map((f) => f.id),
    ['3']
  );

  // Combined intersection: From Phone + Expired + Over 10 MB + Archives
  const combined = FileFilters.filterFiles(files, {
    source: 'device',
    status: 'expired',
    size: 'gt-10mb',
    type: 'archives',
  }, { now });
  assert.deepEqual(combined.map((f) => f.id), ['4']);
  assert.deepEqual(FileFilters.summarizeFiles(combined), { count: 1, totalBytes: 15 * MB });
});
