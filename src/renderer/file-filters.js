'use strict';

/* Shared pure file-filtering helpers for the Desktop Files tab and unit tests. */
(function (root) {
  const CATEGORY_EXTENSIONS = {
    images: new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'heic', 'heif', 'svg', 'tif', 'tiff', 'ico']),
    media: new Set(['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'mp3', 'wav', 'm4a', 'flac', 'ogg', 'aac', 'opus']),
    documents: new Set(['pdf', 'txt', 'md', 'csv', 'json', 'log', 'xml', 'yaml', 'yml', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'rtf', 'odt', 'ods', 'odp', 'epub']),
    archives: new Set(['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'bz2', 'xz']),
  };

  const MB = 1024 * 1024;
  const HOUR_MS = 3600 * 1000;
  const DAY_MS = 24 * HOUR_MS;

  function getExtension(name) {
    const base = String(name || '');
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  }

  function categorizeFile(name) {
    const ext = getExtension(name);
    if (!ext) return 'other';
    for (const [category, extensions] of Object.entries(CATEGORY_EXTENSIONS)) {
      if (extensions.has(ext)) return category;
    }
    return 'other';
  }

  function fileTimestamp(file) {
    const value = file?.timestamp ?? file?.date;
    const ts = typeof value === 'number' ? value : new Date(value).getTime();
    return Number.isFinite(ts) ? ts : 0;
  }

  function isFileExpired(file, fileTtlHours = 24, now = Date.now()) {
    if (typeof file?.expired === 'boolean') return file.expired;
    const ts = fileTimestamp(file);
    if (!ts) return true;
    const ttl = Number(fileTtlHours) > 0 ? Number(fileTtlHours) : 24;
    return ts + ttl * HOUR_MS <= now;
  }

  function defaultFilters() {
    return {
      search: '',
      type: 'all',
      source: 'all',
      status: 'all',
      size: 'all',
    };
  }

  function hasActiveFilters(filters = {}) {
    return Boolean(
      String(filters.search || '').trim() ||
      (filters.type && filters.type !== 'all') ||
      (filters.source && filters.source !== 'all') ||
      (filters.status && filters.status !== 'all') ||
      (filters.size && filters.size !== 'all')
    );
  }

  function filterFiles(files, filters = {}, options = {}) {
    const list = Array.isArray(files) ? files : [];
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const fileTtlHours = Number.isFinite(options.fileTtlHours) ? options.fileTtlHours : 24;
    const search = String(filters.search || '').trim().toLowerCase();
    const type = filters.type || 'all';
    const source = filters.source || 'all';
    const status = filters.status || 'all';
    const size = filters.size || 'all';

    return list.filter((file) => {
      if (!file) return false;
      if (search && !String(file.name || '').toLowerCase().includes(search)) return false;
      if (type !== 'all' && categorizeFile(file.name) !== type) return false;
      if (source === 'desktop' && file.origin !== 'desktop') return false;
      if (source === 'device' && file.origin === 'desktop') return false;

      if (status !== 'all') {
        const expired = isFileExpired(file, fileTtlHours, now);
        const ageMs = Math.max(0, now - fileTimestamp(file));
        if (status === 'expired' && !expired) return false;
        if (status === 'active' && (expired || file.available === false)) return false;
        if (status === 'unavailable' && file.available !== false) return false;
        if (status === 'older-24h' && ageMs < DAY_MS) return false;
        if (status === 'older-7d' && ageMs < 7 * DAY_MS) return false;
        if (status === 'older-30d' && ageMs < 30 * DAY_MS) return false;
      }

      if (size !== 'all') {
        const bytes = Number(file.size) || 0;
        if (size === 'gt-1mb' && bytes < MB) return false;
        if (size === 'gt-10mb' && bytes < 10 * MB) return false;
        if (size === 'gt-50mb' && bytes < 50 * MB) return false;
        if (size === 'lt-1mb' && bytes >= MB) return false;
      }

      return true;
    });
  }

  function summarizeFiles(files) {
    const list = Array.isArray(files) ? files : [];
    let totalBytes = 0;
    for (const file of list) totalBytes += Number(file?.size) || 0;
    return { count: list.length, totalBytes };
  }

  const api = {
    CATEGORY_EXTENSIONS,
    getExtension,
    categorizeFile,
    fileTimestamp,
    isFileExpired,
    defaultFilters,
    hasActiveFilters,
    filterFiles,
    summarizeFiles,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.FileFilters = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
