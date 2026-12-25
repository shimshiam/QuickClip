// ============================================================
// QuickClip — Desktop Renderer UI Logic (Modern Brushed)
// Uses the window.quickclip preload API
// ============================================================

(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  const dom = {
    statusDot:            $('#statusDot'),
    statusText:           $('#statusText'),
    connectionBadge:      $('#connectionBadge'),
    pauseSyncBtn:         $('#pauseSyncBtn'),
    pauseSyncLabel:       $('#pauseSyncLabel'),
    pausedBanner:         $('#pausedBanner'),
    resumeFromBanner:     $('#resumeFromBanner'),

    tabBtns:              $$('.tab-btn'),
    tabPanels:            $$('.tab-panel'),
    navClipboardCount:    $('#navClipboardCount'),
    navFilesCount:        $('#navFilesCount'),

    railStorageUsed:      $('#railStorageUsed'),
    railStorageBar:       $('#railStorageBar'),
    railStorageQuota:     $('#railStorageQuota'),
    dropzoneQuota:        $('#dropzoneQuota'),

    qrImage:              $('#qrCodeImage'),
    qrPlaceholder:        $('#qrPlaceholder'),
    pairStatusPill:       $('#pairStatusPill'),
    regenPairingBtn:      $('#regenPairingBtn'),
    serverUrl:            $('#serverUrl'),
    serverUrlWrap:        $('#serverUrlWrap'),
    downloadCaBtn:        $('#downloadCaBtn'),
    setupToggle:          $('#setupToggle'),
    setupContent:         $('#setupContent'),

    clipboardList:        $('#clipboardList'),
    clipboardEmpty:       $('#clipboardEmpty'),
    clipboardEmptyTitle:  $('#clipboardEmptyTitle'),
    clipboardEmptySub:    $('#clipboardEmptySub'),
    clipboardSearch:      $('#clipboardSearch'),
    clipFilterBtns:       $$('.clip-filter-btn'),
    clipboardMetaSub:     $('#clipboardMetaSubtitle'),
    clearHistoryBtn:      $('#clearHistoryBtn'),

    filesList:              $('#filesList'),
    filesEmpty:             $('#filesEmpty'),
    filesEmptyTitle:        $('#filesEmptyTitle'),
    filesEmptySub:          $('#filesEmptySub'),
    filesEmptyResetBtn:     $('#filesEmptyResetBtn'),
    filesControls:          $('#filesControls'),
    fileSearch:             $('#fileSearch'),
    fileTypeFilter:         $('#fileTypeFilter'),
    fileSourceFilter:       $('#fileSourceFilter'),
    fileStatusFilter:       $('#fileStatusFilter'),
    fileSizeFilter:         $('#fileSizeFilter'),
    clearFileFiltersBtn:    $('#clearFileFiltersBtn'),
    filesBatchBar:          $('#filesBatchBar'),
    selectAllFilesCheckbox: $('#selectAllFilesCheckbox'),
    filesSelectionSummary:  $('#filesSelectionSummary'),
    quickExpiredCleanupBtn: $('#quickExpiredCleanupBtn'),
    clearFileSelectionBtn:  $('#clearFileSelectionBtn'),
    batchDeleteFilesBtn:    $('#batchDeleteFilesBtn'),
    deleteMatchingFilesBtn: $('#deleteMatchingFilesBtn'),
    fileDropzone:           $('#fileDropzone'),
    sendFilesBtn:           $('#sendFilesBtn'),
    fileSortSelect:         $('#fileSortSelect'),
    filesMetaSub:           $('#filesMetaSubtitle'),

    settingSyncText:      $('#settingSyncText'),
    settingSyncImages:    $('#settingSyncImages'),
    settingSyncFiles:     $('#settingSyncFiles'),
    settingMaxHistory:    $('#settingMaxHistory'),
    networkAdapterSelect: $('#networkAdapterSelect'),
    networkAdapterSummary:$('#networkAdapterSummary'),
    networkSettingsCard:  $('#networkSettingsCard'),

    toastContainer:       $('#toastContainer'),
    footerAdapter:        $('#footerAdapter'),
    footerPort:           $('#footerPort'),
    footerIP:             $('#footerIP'),
  };

  let allClipboardItems = [];
  let activeClipFilter = 'all';
  let clipSearchQuery = '';
  let syncPaused = false;

  const FileFilterLib = window.FileFilters;
  let allFiles = [];
  let visibleFiles = [];
  let fileFilters = FileFilterLib ? FileFilterLib.defaultFilters() : { search: '', type: 'all', source: 'all', status: 'all', size: 'all' };
  let selectedFileIds = new Set();
  let lastClickedFileId = null;
  let currentFileTtlHours = 24;

  // ---------- Toast Notifications ----------
  function showToast(message, type = 'success') {
    if (!dom.toastContainer) return;
    const existing = [...dom.toastContainer.children].find((node) => node.dataset.message === message);
    if (existing) existing.remove();
    while (dom.toastContainer.children.length >= 2) dom.toastContainer.firstElementChild.remove();
    const toast = document.createElement('div');
    toast.dataset.message = message;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    toast.className = `toast ${type}`;
    toast.innerHTML = `
      <span>${type === 'success' ? '✓' : '⚠'}</span>
      <span>${escapeHTML(message)}</span>
    `;
    dom.toastContainer.appendChild(toast);

    setTimeout(() => {
      toast.classList.add('dismiss');
      toast.addEventListener('animationend', () => toast.remove(), { once: true });
      setTimeout(() => toast.remove(), 300);
    }, 2800);
  }

  function cleanIpcError(err, fallback) {
    const clean = String(err?.message || '').replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '');
    return clean || fallback;
  }

  // ---------- Tab Switching ----------
  function switchTab(tabName) {
    dom.tabBtns.forEach((btn) => {
      const isActive = btn.dataset.tab === tabName;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });

    dom.tabPanels.forEach((panel) => {
      const active = panel.id === `panel-${tabName}`;
      panel.classList.toggle('active', active);
      panel.inert = !active;
    });
  }

  dom.tabBtns.forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // ---------- Pause / Resume Sync ----------
  function renderPauseState(paused) {
    syncPaused = Boolean(paused);
    if (dom.pauseSyncBtn) {
      dom.pauseSyncBtn.setAttribute('aria-pressed', String(syncPaused));
    }
    if (dom.pauseSyncLabel) {
      dom.pauseSyncLabel.textContent = syncPaused ? 'Paused' : 'Sync Active';
    }
    if (dom.pausedBanner) {
      dom.pausedBanner.hidden = !syncPaused;
    }
  }

  async function toggleSyncPaused(nextValue) {
    if (typeof window.quickclip.setSyncPaused !== 'function') return;
    const target = typeof nextValue === 'boolean' ? nextValue : !syncPaused;
    try {
      const updated = await window.quickclip.setSyncPaused(target);
      renderPauseState(updated);
      showToast(updated ? 'Sync paused' : 'Sync resumed');
    } catch (_) {
      showToast('Could not change pause state', 'error');
    }
  }

  if (dom.pauseSyncBtn) dom.pauseSyncBtn.addEventListener('click', () => toggleSyncPaused());
  if (dom.resumeFromBanner) dom.resumeFromBanner.addEventListener('click', () => toggleSyncPaused(false));

  // ---------- QR Code & Live Expiry Countdown ----------
  let pairingBusy = false;
  let pairingExpiry;
  let pairingCountdown;
  let pairingExpiresAt = 0;

  function updatePairCountdown() {
    if (!dom.pairStatusPill) return;
    if (!pairingExpiresAt) {
      dom.pairStatusPill.classList.remove('live');
      dom.pairStatusPill.textContent = 'Ready to pair';
      return;
    }
    const leftSec = Math.max(0, Math.ceil((pairingExpiresAt - Date.now()) / 1000));
    if (leftSec <= 0) {
      clearPairingCode();
      return;
    }
    const mins = Math.floor(leftSec / 60);
    const secs = String(leftSec % 60).padStart(2, '0');
    dom.pairStatusPill.classList.add('live');
    dom.pairStatusPill.textContent = `Active · ${mins}:${secs} left`;
  }

  function clearPairingCode() {
    clearTimeout(pairingExpiry);
    clearInterval(pairingCountdown);
    pairingExpiresAt = 0;
    dom.qrImage.removeAttribute('src');
    dom.qrImage.classList.remove('loaded');
    $('#qrPlaceholderText').textContent = 'Create pairing code';
    $('#createPairingBtn').setAttribute('aria-label', 'Create pairing code');
    if (dom.regenPairingBtn) dom.regenPairingBtn.textContent = 'Create Code';
    updatePairCountdown();
  }

  async function loadQRCode() {
    if (pairingBusy) return;
    pairingBusy = true;
    clearPairingCode();
    const buttons = [$('#createPairingBtn'), dom.regenPairingBtn, $('#newPairingBtn'), $('#requirePasscode'), $('#pairByIP')].filter(Boolean);
    buttons.forEach((button) => { button.disabled = true; button.setAttribute('aria-busy', 'true'); });
    $('#qrPlaceholderText').textContent = 'Creating pairing code…';
    if (dom.regenPairingBtn) dom.regenPairingBtn.textContent = 'Creating…';
    $('#newPairingBtn').textContent = 'Creating pairing code…';
    try {
      const qrDataUrl = await window.quickclip.getQRCode($('#pairByIP').checked);
      if (!qrDataUrl) throw new Error('Could not create a code. Check remote access in Settings and try again.');
      dom.qrImage.src = qrDataUrl.qr || qrDataUrl;
      dom.qrImage.classList.add('loaded');
      $('#createPairingBtn').setAttribute('aria-label', 'Create a new pairing code');
      if (dom.regenPairingBtn) dom.regenPairingBtn.textContent = 'Regenerate Code';
      pairingExpiresAt = Date.now() + 5 * 60 * 1000;
      updatePairCountdown();
      pairingCountdown = setInterval(updatePairCountdown, 1000);
      pairingExpiry = setTimeout(clearPairingCode, 5 * 60 * 1000);
      showToast('Pairing code ready. Scan it within five minutes.');
    } catch (err) {
      clearPairingCode();
      showToast(err.message || 'Could not create a pairing code. Try again.', 'error');
    } finally {
      pairingBusy = false;
      buttons.forEach((button) => { button.disabled = false; button.removeAttribute('aria-busy'); });
      $('#newPairingBtn').textContent = 'New pairing code';
      if (dom.regenPairingBtn && !pairingExpiresAt) dom.regenPairingBtn.textContent = 'Create Code';
    }
  }

  $('#createPairingBtn').addEventListener('click', loadQRCode);
  if (dom.regenPairingBtn) dom.regenPairingBtn.addEventListener('click', loadQRCode);
  $('#pairByIP').addEventListener('change', () => {
    refreshStatus();
    if (pairingExpiresAt) loadQRCode();
  });

  if (dom.serverUrlWrap) {
    dom.serverUrlWrap.addEventListener('click', async () => {
      const urlText = dom.serverUrl ? dom.serverUrl.textContent : '';
      if (urlText) {
        try {
          await navigator.clipboard.writeText(urlText);
          showToast('Server URL copied');
        } catch (_) { showToast('Could not copy server URL', 'error'); }
      }
    });
  }

  // ---------- Storage Quota Meter ----------
  async function refreshStorageUsage() {
    if (typeof window.quickclip.getStorageUsage !== 'function') return;
    try {
      const info = await window.quickclip.getStorageUsage();
      if (!info || !Number.isFinite(info.quotaBytes)) return;
      const usedMB = Math.round(info.usedBytes / (1024 * 1024));
      const quotaMB = Math.max(1, Math.round(info.quotaBytes / (1024 * 1024)));
      const pct = Math.min(100, Math.round((info.usedBytes / info.quotaBytes) * 100));
      const usedLabel = info.usedBytes < 1024 * 1024 ? formatBytes(info.usedBytes) : `${usedMB.toLocaleString()} MB`;
      if (dom.railStorageUsed) dom.railStorageUsed.textContent = usedLabel;
      if (dom.railStorageBar) dom.railStorageBar.style.width = `${pct}%`;
      if (dom.railStorageQuota) dom.railStorageQuota.textContent = `of ${quotaMB.toLocaleString()} MB · 256 MB floor`;
      if (dom.dropzoneQuota) dom.dropzoneQuota.textContent = `${usedLabel} / ${quotaMB.toLocaleString()} MB`;
    } catch (_) { /* optional in minimal smoke harnesses */ }
  }

  // ---------- Network Adapter Selector ----------
  async function refreshNetworkAdapters() {
    if (typeof window.quickclip.getNetworkInterfaces !== 'function' || !dom.networkAdapterSelect) return;
    try {
      const state = await window.quickclip.getNetworkInterfaces();
      if (!state) return;
      const candidates = Array.isArray(state.candidates) ? state.candidates : [];
      const select = dom.networkAdapterSelect;
      const currentVal = state.preferred ? `${state.preferred.name}|${state.preferred.address}` : '';
      select.replaceChildren();
      const autoOpt = document.createElement('option');
      autoOpt.value = '';
      autoOpt.textContent = 'Automatic';
      select.append(autoOpt);
      for (const entry of candidates) {
        const opt = document.createElement('option');
        opt.value = `${entry.name}|${entry.address}`;
        opt.textContent = `${entry.name} (${entry.address})`;
        select.append(opt);
      }
      if (currentVal && ![...select.options].some((o) => o.value === currentVal)) {
        const missing = document.createElement('option');
        missing.value = currentVal;
        missing.textContent = `${state.preferred.name} (unavailable)`;
        select.append(missing);
      }
      select.value = currentVal;
      if (dom.networkAdapterSummary) {
        const activeEntry = candidates.find((c) => c.address === state.activeIP);
        const label = activeEntry ? `${activeEntry.name} (${state.activeIP}:${state.port})` : `${state.activeIP}:${state.port}`;
        dom.networkAdapterSummary.textContent = `${label} · ${state.preferred ? 'Manual override' : 'Auto-selected'} · Changing restarts QuickClip`;
      }
    } catch (_) {
      if (dom.networkSettingsCard) dom.networkSettingsCard.hidden = true;
    }
  }

  if (dom.networkAdapterSelect) {
    dom.networkAdapterSelect.addEventListener('change', async () => {
      if (typeof window.quickclip.selectNetworkInterface !== 'function') return;
      const val = dom.networkAdapterSelect.value;
      const preferred = val ? { name: val.split('|')[0], address: val.split('|').slice(1).join('|') } : null;
      if (!window.confirm('Changing the network interface saves your choice and restarts QuickClip. Continue?')) {
        await refreshNetworkAdapters();
        return;
      }
      try {
        await window.quickclip.selectNetworkInterface(preferred);
      } catch (err) {
        showToast(cleanIpcError(err, 'Could not change network interface'), 'error');
        await refreshNetworkAdapters();
      }
    });
  }

  // ---------- Connection Status ----------
  async function refreshStatus() {
    try {
      const status = await window.quickclip.getStatus();
      const count = status.deviceCount || status.connectedDevices || 0;
      const isConnected = count > 0;
      if (dom.statusDot) dom.statusDot.className = `status-dot ${isConnected ? 'connected' : 'disconnected'}`;
      if (dom.statusText) {
        dom.statusText.textContent = isConnected
          ? `${count} Device${count > 1 ? 's' : ''}`
          : 'No Devices';
      }
      if (typeof status.paused === 'boolean') renderPauseState(status.paused);

      if (dom.footerAdapter) {
        if (status.adapterName) {
          dom.footerAdapter.textContent = `${status.adapterName} ·`;
          dom.footerAdapter.hidden = false;
        } else {
          dom.footerAdapter.hidden = true;
        }
      }
      if (status.port && dom.footerPort) dom.footerPort.textContent = `Port: ${status.port}`;
      const ip = status.ip || status.localIP;
      if (ip && dom.footerIP) dom.footerIP.textContent = `IP: ${ip}`;
      const ipUrl = ip && status.port ? `https://${ip}:${status.port}` : '';
      const sUrl = (!$('#pairByIP').checked && status.serverUrl) || ipUrl;
      $('#pairByIPRow').hidden = !status.serverUrl || status.serverUrl === ipUrl;
      if (sUrl && dom.serverUrl) dom.serverUrl.textContent = sUrl;
    } catch (err) {
      console.error('Failed to refresh status:', err);
    }
  }

  // ---------- Settings Tab ----------
  async function refreshSettings() {
    try {
      const settings = await window.quickclip.getSettings();
      if (settings && dom.settingSyncText) dom.settingSyncText.checked = settings.syncText !== false;
      if (settings && dom.settingSyncImages) dom.settingSyncImages.checked = settings.syncImages !== false;
      if (settings && dom.settingSyncFiles) dom.settingSyncFiles.checked = settings.syncFiles !== false;
      if (settings && dom.settingMaxHistory) dom.settingMaxHistory.value = settings.maxHistory || 50;

      $('#settingRemoteAccess').checked = settings.remoteAccess !== false;
      $('#requirePasscode').checked = settings.requirePasscode === true;
      $('#pairingPasswordForm').hidden = !settings.requirePasscode;
      $('#pairingPasswordStatus').textContent = settings.hasPairingPassword
        ? 'Password saved. Leave blank to keep it.'
        : 'Set a password to enable protected joining.';
      const clipTtl = settings.clipboardTtlMinutes || 15;
      const fileTtl = settings.fileTtlHours || 24;
      currentFileTtlHours = fileTtl;
      $('#settingClipboardTtl').value = clipTtl;
      $('#settingFileTtl').value = fileTtl;
      $('#settingStorageQuota').value = settings.storageQuotaMB || 2048;
      if (dom.clipboardMetaSub) dom.clipboardMetaSub.textContent = `Session-only · Auto-expires after ${clipTtl} min`;
      if (dom.filesMetaSub) dom.filesMetaSub.textContent = `Up to 500 MB per file · Shares expire after ${fileTtl}h`;
      await refreshDevices();
      await refreshStorageUsage();
    } catch (err) {
      console.error('Failed to refresh settings:', err);
    }
  }

  async function saveSettings() {
    try {
      const updated = {
        remoteAccess: $('#settingRemoteAccess').checked,
        clipboardTtlMinutes: Number($('#settingClipboardTtl').value),
        fileTtlHours: Number($('#settingFileTtl').value),
        storageQuotaMB: Number($('#settingStorageQuota').value),
        syncText: dom.settingSyncText ? dom.settingSyncText.checked : true,
        syncImages: dom.settingSyncImages ? dom.settingSyncImages.checked : true,
        syncFiles: dom.settingSyncFiles ? dom.settingSyncFiles.checked : true,
        maxHistory: dom.settingMaxHistory ? Number(dom.settingMaxHistory.value) : 50,
      };
      if (!await window.quickclip.updateSettings(updated)) throw new Error('Settings could not be saved');
      currentFileTtlHours = updated.fileTtlHours || 24;
      await refreshHistory();
      await refreshFiles();
      await refreshStorageUsage();
      if (dom.clipboardMetaSub) dom.clipboardMetaSub.textContent = `Session-only · Auto-expires after ${updated.clipboardTtlMinutes} min`;
      if (dom.filesMetaSub) dom.filesMetaSub.textContent = `Up to 500 MB per file · Shares expire after ${updated.fileTtlHours}h`;
      showToast('Preferences saved');
    } catch (err) {
      console.error('Failed to update settings:', err);
      showToast('Failed to save preferences', 'error');
      await refreshSettings();
    }
  }

  // Clear labeled permission pill markup (replaces ambiguous icon-only [X][Eye][Pencil])
  function permissionPillContent(title, enabled) {
    return enabled ? `✓ ${title}` : `${title} Off`;
  }

  function reviewPasswordDevices(update, devices) {
    const dialog = $('#passwordDeviceReview'), list = $('#passwordReviewDevices');
    const rows = devices.map((device) => ({
      id: device.id,
      keep: true,
      originalPermissions: { ...device.permissions },
      permissions: { ...device.permissions },
    }));
    function render() {
      list.replaceChildren();
      rows.forEach((row, index) => {
        const device = devices[index];
        const section = document.createElement('div');
        section.className = 'review-device';

        const top = document.createElement('div');
        top.className = 'review-device-top';
        const name = document.createElement('strong');
        name.className = 'review-device-name';
        name.textContent = device.name + (device.connected ? ' · Connected' : ' · Offline');
        name.title = pairedLabel(device);

        const keep = document.createElement('button');
        keep.type = 'button';
        keep.className = 'review-keep';
        keep.textContent = row.keep ? 'Keep' : 'Remove';
        keep.setAttribute('aria-pressed', String(row.keep));
        keep.setAttribute('aria-label', 'Keep ' + device.name);
        keep.onclick = () => { row.keep = !row.keep; render(); };
        top.append(name, keep);

        const controls = document.createElement('div');
        controls.className = 'review-device-controls';
        for (const [key, title] of [['access', 'Access'], ['view', 'View'], ['write', 'Write']]) {
          const control = document.createElement('button');
          control.type = 'button';
          control.className = 'device-permission';
          control.dataset.permission = key;
          control.textContent = permissionPillContent(title, row.permissions[key]);
          control.setAttribute('aria-label', title + ' ' + device.name);
          control.setAttribute('aria-pressed', String(row.permissions[key]));
          control.title = title + ': ' + (row.permissions[key] ? 'on' : 'off');
          control.disabled = !row.keep || (key !== 'access' && !row.permissions.access);
          control.onclick = () => {
            row.permissions[key] = !row.permissions[key];
            render();
            list.children[index].querySelector('[data-permission="' + key + '"]').focus();
          };
          controls.append(control);
        }
        section.append(top, controls);
        list.append(section);
      });
    }
    render();
    $('#passwordReviewError').textContent = '';
    return new Promise((resolve) => {
      let saving = false;
      dialog.oncancel = (event) => { if (saving) event.preventDefault(); };
      dialog.onclose = () => resolve(false);
      $('#reviewCancel').onclick = () => dialog.close();
      $('#reviewKeepAll').onclick = () => { rows.forEach((row) => { row.keep = true; }); render(); };
      $('#reviewRemoveAll').onclick = () => { rows.forEach((row) => { row.keep = false; }); render(); };
      $('#reviewApply').onclick = async () => {
        saving = true;
        dialog.querySelectorAll('button, input').forEach((node) => { node.disabled = true; });
        try {
          if (!await window.quickclip.updateSettings({ ...update, deviceReview: rows })) {
            throw new Error('Could not apply changes. Cancel and reopen the review if devices or permissions changed.');
          }
          dialog.onclose = null;
          dialog.close();
          resolve(true);
        } catch (err) {
          $('#passwordReviewError').textContent = err.message;
        } finally {
          saving = false;
          dialog.querySelectorAll('button').forEach((node) => { node.disabled = false; });
          render();
        }
      };
      dialog.showModal();
    });
  }

  async function savePairingPassword(event) {
    event?.preventDefault();
    const toggle = $('#requirePasscode');
    const input = $('#pairingPassword');
    $('#pairingPasswordForm').hidden = !toggle.checked;
    const settings = await window.quickclip.getSettings();
    if (toggle.checked && !input.value && !settings.hasPairingPassword) {
      input.focus();
      return;
    }
    toggle.disabled = true;
    $('#savePairingPassword').disabled = true;
    try {
      const update = { requirePasscode: toggle.checked };
      if (toggle.checked && input.value) update.pairingPassword = input.value;
      const devices = update.pairingPassword && settings.hasPairingPassword ? await window.quickclip.getTrustedDevices() : [];
      if (devices.length > 0) {
        if (!await reviewPasswordDevices(update, devices)) return;
      } else if (!await window.quickclip.updateSettings(update)) {
        throw new Error('Could not save joining password');
      }
      input.value = '';
      await refreshSettings();
      clearPairingCode();
      await loadQRCode();
      if (update.pairingPassword && event?.type === 'submit') showToast('Password saved');
    } catch (err) {
      showToast(err.message, 'error');
      await refreshSettings();
    } finally {
      toggle.disabled = false;
      $('#savePairingPassword').disabled = false;
    }
  }

  $('#requirePasscode').addEventListener('change', savePairingPassword);
  $('#pairingPasswordForm').addEventListener('submit', savePairingPassword);

  if (dom.settingSyncText) dom.settingSyncText.addEventListener('change', saveSettings);
  if (dom.settingSyncImages) dom.settingSyncImages.addEventListener('change', saveSettings);
  if (dom.settingSyncFiles) dom.settingSyncFiles.addEventListener('change', saveSettings);
  if (dom.settingMaxHistory) dom.settingMaxHistory.addEventListener('change', saveSettings);

  // ---------- Devices Drawer ----------
  const deviceDrawer = $('#deviceDrawer');
  let drawerSignature = '';
  let drawerCloseTimer;

  function closeDeviceDrawer() {
    if (!deviceDrawer.open || deviceDrawer.classList.contains('closing')) return;
    deviceDrawer.classList.add('closing');
    drawerCloseTimer = setTimeout(() => {
      deviceDrawer.close();
      deviceDrawer.classList.remove('closing');
      dom.connectionBadge.setAttribute('aria-expanded', 'false');
      dom.connectionBadge.focus();
    }, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 100);
  }

  dom.connectionBadge.addEventListener('click', async () => {
    clearTimeout(drawerCloseTimer);
    deviceDrawer.classList.remove('closing');
    deviceDrawer.showModal();
    dom.connectionBadge.setAttribute('aria-expanded', 'true');
    $('#closeDeviceDrawer').focus();
    $('#deviceDrawerStatus').textContent = 'Loading devices…';
    try { await refreshDevices(); $('#deviceDrawerStatus').textContent = ''; }
    catch (_) { $('#deviceDrawerStatus').textContent = 'Could not load devices. Close and reopen to retry.'; }
  });
  $('#closeDeviceDrawer').addEventListener('click', closeDeviceDrawer);
  deviceDrawer.addEventListener('cancel', (event) => { event.preventDefault(); closeDeviceDrawer(); });
  deviceDrawer.addEventListener('click', (event) => {
    const bounds = deviceDrawer.getBoundingClientRect();
    if (event.target === deviceDrawer && (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom)) {
      closeDeviceDrawer();
    }
  });

  if ($('#drawerPairNewBtn')) {
    $('#drawerPairNewBtn').addEventListener('click', () => {
      closeDeviceDrawer();
      switchTab('pair');
      loadQRCode();
    });
  }

  async function handleDisconnectAll() {
    try {
      await window.quickclip.disconnectAll();
      clearPairingCode();
      await refreshDevices();
      await refreshStatus();
      showToast('All devices removed. Generate a new code to pair again.');
    } catch (_) {
      showToast('Could not disconnect devices', 'error');
    }
  }

  if ($('#drawerDisconnectAllBtn')) {
    $('#drawerDisconnectAllBtn').addEventListener('click', handleDisconnectAll);
  }

  function renderDrawerDevices(devices) {
    const meta = $('#drawerCountMeta');
    if (meta) meta.textContent = `${devices.length} of 20 paired · 90d idle expiry`;
    const signature = JSON.stringify(devices);
    if (signature === drawerSignature) return;
    drawerSignature = signature;
    const list = $('#drawerDeviceList');
    const focused = document.activeElement?.dataset.control;
    list.replaceChildren();
    if (!devices.length) {
      const empty = document.createElement('p');
      empty.className = 'drawer-description';
      empty.textContent = 'No paired devices. Create a pairing code in the Pair tab to connect your phone.';
      list.append(empty);
    }
    for (const device of devices) {
      const card = document.createElement('section');
      card.className = 'device-card';

      const top = document.createElement('div');
      top.className = 'device-card-top';

      const identity = document.createElement('div');
      identity.className = 'device-identity';
      const heading = document.createElement('h3');
      heading.className = 'device-name';
      heading.title = device.name;
      const dot = document.createElement('span');
      dot.className = `status-dot ${device.connected ? 'connected' : 'disconnected'}`;
      dot.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span');
      name.textContent = device.name;
      heading.append(dot, name);

      const status = document.createElement('p');
      status.className = 'drawer-description';
      const permissions = { view: true, write: true, access: true, ...device.permissions };
      status.textContent = (!permissions.access ? 'Access off' : device.connected ? 'Connected' : 'Offline') + ' · ' + pairedLabel(device);
      identity.append(heading, status);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'device-remove';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', 'Remove ' + device.name);
      remove.dataset.control = device.id + ':remove';
      remove.addEventListener('click', async () => {
        if (!window.confirm('Remove ' + device.name + '? A new pairing code will be required to connect again.')) return;
        remove.disabled = true;
        try {
          await window.quickclip.revokeDevice(device.id);
          clearPairingCode();
          await refreshDevices();
          await refreshStatus();
          $('#deviceDrawerStatus').textContent = 'Device removed';
          $('#closeDeviceDrawer').focus();
        } catch (_) {
          remove.disabled = false;
          $('#deviceDrawerStatus').textContent = 'Could not remove device. Try again.';
        }
      });

      top.append(identity, remove);

      const actions = document.createElement('div');
      actions.className = 'device-permissions';
      for (const [key, title, description] of [
        ['access', 'Access', 'Allow this device to connect without pairing again'],
        ['view', 'View', 'Read shared clipboard items and download files'],
        ['write', 'Write', 'Send clipboard items and files to this computer'],
      ]) {
        const control = document.createElement('button');
        control.type = 'button';
        control.className = 'device-permission';
        control.dataset.permission = key;
        const enabled = permissions[key];
        control.textContent = permissionPillContent(title, enabled);
        control.setAttribute('aria-label', title);
        control.setAttribute('aria-pressed', String(enabled));
        control.title = title + ': ' + (enabled ? 'on' : 'off') + '. Click to turn ' + (enabled ? 'off' : 'on') + '. ' + description;
        control.dataset.control = device.id + ':' + key;
        control.disabled = key !== 'access' && !permissions.access;
        control.addEventListener('click', async () => {
          control.disabled = true;
          $('#deviceDrawerStatus').textContent = 'Saving permissions…';
          try {
            await window.quickclip.setDevicePermissions(device.id, { [key]: !enabled });
            await refreshDevices();
            await refreshStatus();
            $('#deviceDrawerStatus').textContent = title + ' updated';
          } catch (_) {
            $('#deviceDrawerStatus').textContent = 'Could not save permission. Try again.';
          } finally {
            control.disabled = key !== 'access' && !permissions.access;
          }
        });
        actions.append(control);
      }

      card.append(top, actions);
      list.append(card);
    }
    if (focused) [...list.querySelectorAll('[data-control]')].find((node) => node.dataset.control === focused)?.focus();
  }

  let settingsDevicesSignature = '';
  async function refreshDevices() {
    const container = $('#trustedDevices');
    const devices = await window.quickclip.getTrustedDevices();
    renderDrawerDevices(devices);
    const signature = JSON.stringify(devices);
    if (signature === settingsDevicesSignature) return;
    settingsDevicesSignature = signature;
    const focused = document.activeElement?.dataset.settingsDeviceControl;
    container.replaceChildren();
    if (!devices.length) {
      const empty = document.createElement('div');
      empty.className = 'settings-empty-devices';
      empty.textContent = 'No trusted devices paired yet.';
      container.append(empty);
      return;
    }
    for (const device of devices) {
      const row = document.createElement('div');
      row.className = 'settings-row settings-device-row';
      const label = document.createElement('div');
      label.className = 'settings-label settings-device-name';
      const name = document.createElement('span');
      name.className = 'settings-title';
      name.textContent = device.name;
      name.title = device.name;
      const paired = document.createElement('span');
      paired.className = 'settings-desc';
      paired.textContent = (device.connected ? 'Connected' : 'Offline') + ' · ' + pairedLabel(device);
      paired.title = 'Paired ' + new Date(device.pairedAt).toLocaleString();
      label.append(name, paired);

      const controls = document.createElement('div');
      controls.className = 'settings-device-controls';
      const permissions = { access: true, view: true, write: true, ...device.permissions };
      for (const [key, title, help] of [
        ['access', 'Access', 'Allow this device to connect without pairing again'],
        ['view', 'View', 'Read shared clipboard items and download files'],
        ['write', 'Write', 'Send clipboard items and files to this computer'],
      ]) {
        const group = document.createElement('div');
        group.className = 'settings-device-toggle';
        const caption = document.createElement('label');
        caption.textContent = title;
        const toggle = document.createElement('label');
        toggle.className = 'apple-switch';
        toggle.title = help;
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = permissions[key];
        input.id = 'device-setting-' + device.id + '-' + key;
        caption.htmlFor = input.id;
        input.dataset.settingsDeviceControl = device.id + ':' + key;
        input.disabled = key !== 'access' && !permissions.access;
        const slider = document.createElement('span');
        slider.className = 'switch-slider';
        slider.setAttribute('aria-hidden', 'true');
        input.addEventListener('change', async () => {
          input.disabled = true;
          try {
            await window.quickclip.setDevicePermissions(device.id, { [key]: input.checked });
            await refreshDevices();
            await refreshStatus();
          } catch (_) {
            input.checked = permissions[key];
            showToast('Could not save device permission. Try again.', 'error');
          } finally {
            input.disabled = key !== 'access' && !permissions.access;
          }
        });
        toggle.append(input, slider);
        group.append(caption, toggle);
        controls.append(group);
      }

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'device-remove settings-device-remove';
      button.textContent = 'Remove';
      button.setAttribute('aria-label', 'Remove ' + device.name);
      button.addEventListener('click', async () => {
        try {
          await window.quickclip.revokeDevice(device.id);
          clearPairingCode();
          await refreshDevices();
          await refreshStatus();
        } catch (_) {
          showToast('Could not revoke device', 'error');
        }
      });
      controls.append(button);
      row.append(label, controls);
      container.append(row);
    }
    if (focused) [...container.querySelectorAll('[data-settings-device-control]')].find((node) => node.dataset.settingsDeviceControl === focused)?.focus();
  }

  for (const id of ['settingRemoteAccess', 'settingClipboardTtl', 'settingFileTtl', 'settingStorageQuota']) {
    $('#' + id).addEventListener('change', saveSettings);
  }
  $('#newPairingBtn').addEventListener('click', () => { switchTab('pair'); loadQRCode(); });
  $('#disconnectAllBtn').addEventListener('click', handleDisconnectAll);

  // ---------- Relative Time ----------
  function relativeTime(dateStr) {
    const now = Date.now();
    const then = new Date(dateStr).getTime();
    const diffSec = Math.max(0, Math.floor((now - then) / 1000));
    if (diffSec < 5)    return 'just now';
    if (diffSec < 60)   return `${diffSec}s ago`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60)      return `${mins} min${mins > 1 ? 's' : ''} ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24)       return `${hrs} hour${hrs > 1 ? 's' : ''} ago`;
    const days = Math.floor(hrs / 24);
    return `${days} day${days > 1 ? 's' : ''} ago`;
  }

  // ---------- Clipboard History & Search/Filter ----------
  function createTextIcon() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <line x1="17" y1="6" x2="3" y2="6"/>
      <line x1="21" y1="12" x2="3" y2="12"/>
      <line x1="15" y1="18" x2="3" y2="18"/>
    </svg>`;
  }

  function renderClipboardItem(item) {
    const el = document.createElement('div');
    el.className = 'clipboard-item';

    const isImage = item.type === 'image';
    const sourceCls = item.source === 'remote' ? 'iphone' : 'local';
    const sourceLabel = item.source === 'remote' ? 'Phone' : 'Windows';

    const iconHTML = isImage && item.thumbnail
      ? `<div class="clip-icon image-icon"><img src="${escapeAttr(item.thumbnail)}" alt="thumbnail" /></div>`
      : `<div class="clip-icon">${createTextIcon()}</div>`;

    const preview = isImage
      ? `Clipboard Image${item.size ? ` (${formatBytes(item.size)})` : ''}`
      : escapeHTML(truncate(item.content || '', 160));
    const detail = isImage
      ? (item.size ? formatBytes(item.size) : 'PNG')
      : `${(item.content || '').length} chars`;

    el.innerHTML = `
      ${iconHTML}
      <div class="clip-body">
        <div class="clip-preview">${preview}</div>
        <div class="clip-meta">
          <span class="source-badge ${sourceCls}">${sourceLabel}</span>
          <span class="clip-time">${relativeTime(item.timestamp)}</span>
          <span>·</span>
          <span>${detail}</span>
        </div>
      </div>
      <div class="file-actions">
        <button class="btn chrome-btn btn-sm clip-copy-btn">Copy</button>
      </div>
    `;

    const copyButton = el.querySelector('.clip-copy-btn');
    copyButton.addEventListener('click', async () => {
      copyButton.disabled = true;
      copyButton.textContent = 'Copying…';
      try {
        const result = await window.quickclip.copyHistoryItem(item.id);
        if (!result.ok) throw new Error(result.error);
        copyButton.textContent = 'Copied ✓';
      } catch (err) {
        showToast(err.message || 'Copy failed', 'error');
      } finally {
        setTimeout(() => { copyButton.disabled = false; copyButton.textContent = 'Copy'; }, 1200);
      }
    });

    return el;
  }

  function reconcileRows(container, items, render) {
    const existing = new Map([...container.children].map((row) => [row.dataset.id, row]));
    const keep = new Set();
    items.forEach((item, index) => {
      const id = String(item.id);
      const signature = JSON.stringify(item);
      let row = existing.get(id);
      if (!row || row.dataset.signature !== signature) {
        const next = render(item);
        next.dataset.id = id;
        next.dataset.signature = signature;
        if (row) row.replaceWith(next);
        row = next;
      }
      keep.add(row);
      if (container.children[index] !== row) container.insertBefore(row, container.children[index] || null);
      const time = row.querySelector('.clip-time, .file-meta span:last-child');
      if (time) time.textContent = relativeTime(item.date || item.timestamp);
    });
    [...container.children].forEach((row) => { if (!keep.has(row)) row.remove(); });
  }

  function renderFilteredClipboard() {
    if (!dom.clipboardList) return;
    const filtered = allClipboardItems.filter((item) => {
      if (activeClipFilter !== 'all' && item.type !== activeClipFilter) return false;
      if (!clipSearchQuery) return true;
      const haystack = item.type === 'image' ? 'image png screenshot photo' : String(item.content || '').toLowerCase();
      return haystack.includes(clipSearchQuery);
    });

    reconcileRows(dom.clipboardList, filtered, renderClipboardItem);
    dom.clearHistoryBtn.disabled = allClipboardItems.length === 0;
    if (dom.navClipboardCount) dom.navClipboardCount.textContent = String(allClipboardItems.length);

    if (filtered.length === 0) {
      if (dom.clipboardEmpty) {
        dom.clipboardEmpty.classList.add('visible');
        if (allClipboardItems.length > 0) {
          if (dom.clipboardEmptyTitle) dom.clipboardEmptyTitle.textContent = 'No matching clipboard items';
          if (dom.clipboardEmptySub) dom.clipboardEmptySub.textContent = 'Try clearing your search or switching the type filter';
        } else {
          if (dom.clipboardEmptyTitle) dom.clipboardEmptyTitle.textContent = 'No clipboard items yet';
          if (dom.clipboardEmptySub) dom.clipboardEmptySub.textContent = 'Copy text or images — they\'ll appear here automatically';
        }
      }
      dom.clipboardList.style.display = 'none';
      return;
    }

    if (dom.clipboardEmpty) dom.clipboardEmpty.classList.remove('visible');
    dom.clipboardList.style.display = 'flex';
  }

  async function refreshHistory() {
    try {
      allClipboardItems = (await window.quickclip.getHistory()) || [];
      renderFilteredClipboard();
    } catch (err) {
      console.error('Failed to refresh clipboard history:', err);
    }
  }

  if (dom.clipboardSearch) {
    dom.clipboardSearch.addEventListener('input', () => {
      clipSearchQuery = dom.clipboardSearch.value.trim().toLowerCase();
      renderFilteredClipboard();
    });
  }

  dom.clipFilterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      activeClipFilter = btn.dataset.filter || 'all';
      dom.clipFilterBtns.forEach((b) => b.classList.toggle('active', b === btn));
      renderFilteredClipboard();
    });
  });

  if (dom.clearHistoryBtn) {
    dom.clearHistoryBtn.addEventListener('click', async () => {
      try {
        await window.quickclip.clearHistory();
        await refreshHistory();
        await refreshStorageUsage();
        showToast('Clipboard history cleared');
      } catch (err) {
        console.error('Failed to clear history:', err);
      }
    });
  }

  // ---------- Files List & Drag-and-Drop ----------
  const FILE_SORT_KEY = 'quickclip-file-sort';
  const FILE_SORT_OPTIONS = new Set(['newest', 'oldest', 'name-asc', 'name-desc', 'size-desc', 'size-asc']);

  function getFileSort() {
    const savedSort = localStorage.getItem(FILE_SORT_KEY);
    return FILE_SORT_OPTIONS.has(savedSort) ? savedSort : 'newest';
  }

  function fileTimestamp(file) {
    const value = file.timestamp ?? file.date;
    const timestamp = typeof value === 'number' ? value : new Date(value).getTime();
    return Number.isFinite(timestamp) ? timestamp : 0;
  }

  function sortFiles(files, sortBy) {
    const sorted = [...files];
    const compareName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' });
    sorted.sort((a, b) => {
      switch (sortBy) {
        case 'oldest':    return fileTimestamp(a) - fileTimestamp(b);
        case 'name-asc':  return compareName(a, b);
        case 'name-desc': return compareName(b, a);
        case 'size-desc': return (Number(b.size) || 0) - (Number(a.size) || 0);
        case 'size-asc':  return (Number(a.size) || 0) - (Number(b.size) || 0);
        default:          return fileTimestamp(b) - fileTimestamp(a);
      }
    });
    return sorted;
  }

  function extensionInfo(name) {
    const base = String(name || '');
    const dot = base.lastIndexOf('.');
    const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
    const label = (ext || 'FILE').slice(0, 4).toUpperCase();
    let cls = '';
    if (ext === 'pdf') cls = 'ext-pdf';
    else if (['mp4', 'mov', 'webm', 'mkv', 'avi', 'mp3', 'wav', 'm4a', 'flac', 'ogg'].includes(ext)) cls = 'ext-media';
    else if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'heic'].includes(ext)) cls = 'ext-img';
    else if (['txt', 'md', 'csv', 'json', 'log', 'docx', 'xlsx', 'pptx'].includes(ext)) cls = 'ext-doc';
    else if (['zip', 'tar', 'gz', '7z', 'rar'].includes(ext)) cls = 'ext-zip';
    return { label, cls };
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function isExpiredEntry(file) {
    return FileFilterLib ? FileFilterLib.isFileExpired(file, currentFileTtlHours) : Boolean(file.expired);
  }

  function summarizeList(files) {
    return FileFilterLib ? FileFilterLib.summarizeFiles(files) : {
      count: files.length,
      totalBytes: files.reduce((acc, f) => acc + (Number(f.size) || 0), 0),
    };
  }

  function filtersAreActive() {
    return FileFilterLib ? FileFilterLib.hasActiveFilters(fileFilters) : false;
  }

  function resetFileFilters() {
    fileFilters = FileFilterLib ? FileFilterLib.defaultFilters() : { search: '', type: 'all', source: 'all', status: 'all', size: 'all' };
    if (dom.fileSearch) dom.fileSearch.value = '';
    if (dom.fileTypeFilter) dom.fileTypeFilter.value = 'all';
    if (dom.fileSourceFilter) dom.fileSourceFilter.value = 'all';
    if (dom.fileStatusFilter) dom.fileStatusFilter.value = 'all';
    if (dom.fileSizeFilter) dom.fileSizeFilter.value = 'all';
    renderFilteredFiles();
  }

  function toggleFileSelection(fileId, checked, shiftKey) {
    if (shiftKey && lastClickedFileId && lastClickedFileId !== fileId) {
      const start = visibleFiles.findIndex((f) => f.id === lastClickedFileId);
      const end = visibleFiles.findIndex((f) => f.id === fileId);
      if (start !== -1 && end !== -1) {
        const [lo, hi] = start < end ? [start, end] : [end, start];
        for (let i = lo; i <= hi; i++) {
          if (checked) selectedFileIds.add(visibleFiles[i].id);
          else selectedFileIds.delete(visibleFiles[i].id);
        }
        lastClickedFileId = fileId;
        syncFileSelectionUI();
        return;
      }
    }
    if (checked) selectedFileIds.add(fileId);
    else selectedFileIds.delete(fileId);
    lastClickedFileId = fileId;
    syncFileSelectionUI();
  }

  function syncFileSelectionUI() {
    if (!dom.filesList) return;
    for (const row of dom.filesList.children) {
      const id = row.dataset.id;
      const isSelected = selectedFileIds.has(id);
      row.classList.toggle('selected', isSelected);
      const box = row.querySelector('.file-select-checkbox');
      if (box) box.checked = isSelected;
    }

    const activeFilters = filtersAreActive();
    if (dom.fileTypeFilter) dom.fileTypeFilter.classList.toggle('active-filter', fileFilters.type !== 'all');
    if (dom.fileSourceFilter) dom.fileSourceFilter.classList.toggle('active-filter', fileFilters.source !== 'all');
    if (dom.fileStatusFilter) dom.fileStatusFilter.classList.toggle('active-filter', fileFilters.status !== 'all');
    if (dom.fileSizeFilter) dom.fileSizeFilter.classList.toggle('active-filter', fileFilters.size !== 'all');
    if (dom.clearFileFiltersBtn) dom.clearFileFiltersBtn.hidden = !activeFilters;

    const expiredCount = allFiles.filter((file) => isExpiredEntry(file)).length;
    if (dom.quickExpiredCleanupBtn) {
      dom.quickExpiredCleanupBtn.hidden = expiredCount === 0;
      dom.quickExpiredCleanupBtn.textContent = `Expired (${expiredCount})`;
      dom.quickExpiredCleanupBtn.classList.toggle('active', fileFilters.status === 'expired');
      dom.quickExpiredCleanupBtn.title = 'Filter to expired shares and select them for deletion';
    }

    const selectedVisible = visibleFiles.filter((file) => selectedFileIds.has(file.id));
    const selectedSummary = summarizeList(selectedVisible);
    const visibleSummary = summarizeList(visibleFiles);

    if (dom.selectAllFilesCheckbox) {
      dom.selectAllFilesCheckbox.disabled = visibleFiles.length === 0;
      dom.selectAllFilesCheckbox.checked = visibleFiles.length > 0 && selectedVisible.length === visibleFiles.length;
      dom.selectAllFilesCheckbox.indeterminate = selectedVisible.length > 0 && selectedVisible.length < visibleFiles.length;
    }

    if (dom.filesBatchBar) {
      dom.filesBatchBar.classList.toggle('has-selection', selectedVisible.length > 0);
    }

    if (dom.filesSelectionSummary) {
      if (selectedVisible.length > 0) {
        dom.filesSelectionSummary.textContent = `${selectedVisible.length} of ${visibleFiles.length} selected · ${formatBytes(selectedSummary.totalBytes)}`;
      } else if (activeFilters) {
        dom.filesSelectionSummary.textContent = `Showing ${visibleFiles.length} of ${allFiles.length} · ${formatBytes(visibleSummary.totalBytes)}`;
      } else {
        dom.filesSelectionSummary.textContent = `Select all (${allFiles.length})`;
      }
    }

    if (dom.clearFileSelectionBtn) dom.clearFileSelectionBtn.hidden = selectedVisible.length === 0;

    if (dom.batchDeleteFilesBtn) {
      dom.batchDeleteFilesBtn.hidden = selectedVisible.length === 0;
      if (selectedVisible.length > 0) {
        dom.batchDeleteFilesBtn.textContent = `Delete Selected (${selectedVisible.length} · ${formatBytes(selectedSummary.totalBytes)})`;
      }
    }

    if (dom.deleteMatchingFilesBtn) {
      const showMatching = selectedVisible.length === 0 && visibleFiles.length > 0 && (activeFilters || allFiles.length > 1);
      dom.deleteMatchingFilesBtn.hidden = !showMatching;
      if (showMatching) {
        const prefix = activeFilters ? 'Delete Filtered' : 'Delete All';
        dom.deleteMatchingFilesBtn.textContent = `${prefix} (${visibleFiles.length} · ${formatBytes(visibleSummary.totalBytes)})`;
      }
    }
  }

  async function runBatchDelete(targets) {
    const ids = targets.map((file) => file.id);
    if (typeof window.quickclip.deleteFiles === 'function') {
      return window.quickclip.deleteFiles(ids);
    }
    // Fallback for test harnesses that only expose single deleteFile.
    const deleted = [];
    const failed = [];
    let freedBytes = 0;
    for (const file of targets) {
      try {
        await window.quickclip.deleteFile(file.id);
        deleted.push(file.id);
        freedBytes += Number(file.size) || 0;
      } catch (err) {
        failed.push({ id: file.id, name: file.name, error: err?.message || 'Delete failed' });
      }
    }
    return { deleted, deletedCount: deleted.length, freedBytes, failed };
  }

  function openBatchDeleteModal(targets) {
    if (!targets || targets.length === 0) return;
    const dialog = $('#batchDeleteModal');
    const titleEl = $('#batchDeleteTitle');
    const summaryEl = $('#batchDeleteSummary');
    const listEl = $('#batchDeleteFileList');
    const errorEl = $('#batchDeleteError');
    const confirmBtn = $('#batchDeleteConfirm');
    const cancelBtn = $('#batchDeleteCancel');
    if (!dialog) return;

    const summary = summarizeList(targets);
    const expiredCount = targets.filter((f) => isExpiredEntry(f)).length;
    const activeCount = targets.length - expiredCount;
    const copyWord = targets.length === 1 ? 'copy' : 'copies';

    titleEl.textContent = `Delete ${targets.length} saved ${copyWord}?`;
    const parts = [];
    if (expiredCount > 0) parts.push(`${expiredCount} expired`);
    if (activeCount > 0) parts.push(`${activeCount} still shared with phones`);
    summaryEl.innerHTML = `
      <strong>Reclaims ${escapeHTML(formatBytes(summary.totalBytes))}</strong>
      <span class="batch-delete-summary-meta">${escapeHTML(parts.join(' · '))}</span>
    `;

    listEl.replaceChildren();
    for (const file of targets) {
      const ext = extensionInfo(file.name);
      const isDesktop = file.origin === 'desktop';
      const expired = isExpiredEntry(file);
      const row = document.createElement('div');
      row.className = 'batch-delete-row';
      row.innerHTML = `
        <div class="file-icon ${ext.cls}">${escapeHTML(ext.label)}</div>
        <div class="batch-delete-row-info">
          <div class="batch-delete-row-name" title="${escapeAttr(file.name)}">${escapeHTML(file.name)}</div>
          <div class="batch-delete-row-meta">
            <span class="source-badge ${isDesktop ? 'local' : 'iphone'}">${isDesktop ? 'Windows' : 'Phone'}</span>
            ${expired ? '<span class="file-status-badge expired">Expired</span>' : ''}
            ${file.available === false ? '<span class="file-status-badge missing">Missing</span>' : ''}
            <span>${relativeTime(file.date || file.timestamp)}</span>
          </div>
        </div>
        <span class="batch-delete-row-size">${formatBytes(file.size)}</span>
      `;
      listEl.append(row);
    }

    errorEl.textContent = '';
    confirmBtn.textContent = `Delete ${targets.length} ${targets.length === 1 ? 'Copy' : 'Copies'}`;
    confirmBtn.disabled = false;
    cancelBtn.disabled = false;

    let deleting = false;
    dialog.oncancel = (event) => { if (deleting) event.preventDefault(); };
    dialog.onclick = (event) => {
      if (deleting || event.target !== dialog) return;
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) {
        dialog.close();
      }
    };
    cancelBtn.onclick = () => { if (!deleting) dialog.close(); };
    confirmBtn.onclick = async () => {
      deleting = true;
      confirmBtn.disabled = true;
      cancelBtn.disabled = true;
      confirmBtn.textContent = 'Deleting…';
      errorEl.textContent = '';
      try {
        const result = await runBatchDelete(targets);
        for (const id of (result.deleted || [])) selectedFileIds.delete(id);
        await refreshFiles();
        await refreshStorageUsage();
        const deletedCount = result.deletedCount ?? (result.deleted ? result.deleted.length : 0);
        const failed = result.failed || [];
        if (deletedCount === 0 && failed.length > 0) {
          errorEl.textContent = `Could not delete ${failed.length === 1 ? failed[0].name : `${failed.length} files`}: ${failed[0].error || 'file may be open in another app'}`;
          confirmBtn.textContent = `Retry (${targets.length})`;
          confirmBtn.disabled = false;
          cancelBtn.disabled = false;
          return;
        }
        dialog.close();
        if (failed.length > 0) {
          showToast(`Deleted ${deletedCount} saved ${deletedCount === 1 ? 'copy' : 'copies'} (${formatBytes(result.freedBytes)} freed); ${failed.length} could not be deleted`, 'error');
        } else if (deletedCount > 0) {
          showToast(`Deleted ${deletedCount} saved ${deletedCount === 1 ? 'copy' : 'copies'} (${formatBytes(result.freedBytes)} freed)`);
        }
      } catch (err) {
        errorEl.textContent = cleanIpcError(err, 'Could not delete saved copies');
        confirmBtn.textContent = `Delete ${targets.length} ${targets.length === 1 ? 'Copy' : 'Copies'}`;
        confirmBtn.disabled = false;
        cancelBtn.disabled = false;
      } finally {
        deleting = false;
      }
    };

    dialog.showModal();
  }

  function renderFileItem(file) {
    const el = document.createElement('div');
    el.className = 'file-item';
    const ext = extensionInfo(file.name);
    const isDesktop = file.origin === 'desktop';
    const expired = isExpiredEntry(file);

    el.innerHTML = `
      <label class="file-checkbox-wrap" title="Select for batch delete">
        <input type="checkbox" class="file-checkbox file-select-checkbox" aria-label="Select ${escapeAttr(file.name)}" />
      </label>
      <div class="file-icon ${ext.cls}">${escapeHTML(ext.label)}</div>
      <div class="file-body">
        <div class="file-name" title="${escapeAttr(file.name)}">${escapeHTML(file.name)}</div>
        <div class="file-meta">
          <span class="source-badge ${isDesktop ? 'local' : 'iphone'}">${isDesktop ? 'Windows' : 'Phone'}</span>
          ${expired ? '<span class="file-status-badge expired">Expired</span>' : ''}
          ${file.available === false ? '<span class="file-status-badge missing">Missing</span>' : ''}
          <span>${formatBytes(file.size)}</span>
          <span>·</span>
          <span class="file-time">${relativeTime(file.date || file.timestamp)}</span>
        </div>
      </div>
      <div class="file-actions">
        <button class="btn chrome-btn btn-sm file-open-btn" title="Open file" ${file.available === false ? 'disabled' : ''}>${file.available === false ? 'Unavailable' : 'Open'}</button>
        <button class="btn btn-ghost btn-sm file-folder-btn" title="Show in Explorer">Folder</button>
      </div>
    `;

    const checkbox = el.querySelector('.file-select-checkbox');
    checkbox.checked = selectedFileIds.has(file.id);
    el.classList.toggle('selected', checkbox.checked);
    checkbox.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleFileSelection(file.id, checkbox.checked, event.shiftKey);
    });

    FilePreview.attach(el.querySelector('.file-icon'), file, async () => {
      const result = await window.quickclip.previewFile(file.id);
      return new Blob([result.bytes], { type: result.type });
    });

    el.querySelector('.file-open-btn').addEventListener('click', () => {
      window.quickclip.openFile(file.path || file.id).then((result) => {
        if (!result) showToast('File could not be opened or is blocked for safety', 'error');
        else if (result === 'revealed') showToast('Shown in Explorer. Windows will check this file type when you open it.');
      });
    });

    el.querySelector('.file-folder-btn').addEventListener('click', () => {
      window.quickclip.showInExplorer(file.path || file.id);
    });

    const remove = document.createElement('button');
    remove.className = 'btn btn-ghost btn-sm btn-danger-text';
    remove.textContent = 'Delete saved copy';
    remove.addEventListener('click', async () => {
      if (!window.confirm('Delete the QuickClip saved copy? The original source file will not be deleted.')) return;
      try {
        await window.quickclip.deleteFile(file.id);
        selectedFileIds.delete(file.id);
        await refreshFiles();
        await refreshStorageUsage();
      } catch (_) {
        showToast('Could not delete saved copy', 'error');
      }
    });
    el.querySelector('.file-actions').append(remove);
    return el;
  }

  function renderFilteredFiles() {
    if (!dom.filesList) return;
    const existingIds = new Set(allFiles.map((file) => file.id));
    for (const id of [...selectedFileIds]) {
      if (!existingIds.has(id)) selectedFileIds.delete(id);
    }

    const filtered = FileFilterLib
      ? FileFilterLib.filterFiles(allFiles, fileFilters, { fileTtlHours: currentFileTtlHours })
      : allFiles;
    visibleFiles = sortFiles(filtered, getFileSort());

    if (dom.navFilesCount) dom.navFilesCount.textContent = String(allFiles.length);
    if (dom.filesControls) dom.filesControls.hidden = allFiles.length === 0;

    reconcileRows(dom.filesList, visibleFiles, renderFileItem);
    syncFileSelectionUI();

    if (visibleFiles.length === 0) {
      if (dom.filesEmpty) {
        dom.filesEmpty.classList.add('visible');
        const hasHiddenFiles = allFiles.length > 0;
        if (dom.filesEmptyTitle) {
          dom.filesEmptyTitle.textContent = hasHiddenFiles ? 'No matching saved files' : 'No files shared or received yet';
        }
        if (dom.filesEmptySub) {
          dom.filesEmptySub.textContent = hasHiddenFiles
            ? 'Try adjusting or resetting your filters above'
            : 'Drop files above, click "Share File with Mobile", or send files from your iPhone';
        }
        if (dom.filesEmptyResetBtn) dom.filesEmptyResetBtn.hidden = !hasHiddenFiles;
      }
      dom.filesList.style.display = 'none';
      return;
    }

    if (dom.filesEmpty) dom.filesEmpty.classList.remove('visible');
    dom.filesList.style.display = 'flex';
  }

  async function refreshFiles() {
    try {
      allFiles = (await window.quickclip.getFiles()) || [];
      renderFilteredFiles();
    } catch (err) {
      console.error('Failed to refresh files:', err);
    }
  }

  if (dom.fileSortSelect) {
    dom.fileSortSelect.value = getFileSort();
    dom.fileSortSelect.addEventListener('change', () => {
      const selectedSort = FILE_SORT_OPTIONS.has(dom.fileSortSelect.value) ? dom.fileSortSelect.value : 'newest';
      localStorage.setItem(FILE_SORT_KEY, selectedSort);
      renderFilteredFiles();
    });
  }

  if (dom.fileSearch) {
    dom.fileSearch.addEventListener('input', () => {
      fileFilters.search = dom.fileSearch.value;
      renderFilteredFiles();
    });
  }

  for (const [el, key] of [
    [dom.fileTypeFilter, 'type'],
    [dom.fileSourceFilter, 'source'],
    [dom.fileStatusFilter, 'status'],
    [dom.fileSizeFilter, 'size'],
  ]) {
    if (!el) continue;
    el.addEventListener('change', () => {
      fileFilters[key] = el.value || 'all';
      renderFilteredFiles();
    });
  }

  if (dom.clearFileFiltersBtn) dom.clearFileFiltersBtn.addEventListener('click', resetFileFilters);
  if (dom.filesEmptyResetBtn) dom.filesEmptyResetBtn.addEventListener('click', resetFileFilters);

  if (dom.selectAllFilesCheckbox) {
    dom.selectAllFilesCheckbox.addEventListener('change', () => {
      const checked = dom.selectAllFilesCheckbox.checked;
      for (const file of visibleFiles) {
        if (checked) selectedFileIds.add(file.id);
        else selectedFileIds.delete(file.id);
      }
      syncFileSelectionUI();
    });
  }

  if (dom.clearFileSelectionBtn) {
    dom.clearFileSelectionBtn.addEventListener('click', () => {
      selectedFileIds.clear();
      lastClickedFileId = null;
      syncFileSelectionUI();
    });
  }

  if (dom.quickExpiredCleanupBtn) {
    dom.quickExpiredCleanupBtn.addEventListener('click', () => {
      fileFilters = FileFilterLib ? { ...FileFilterLib.defaultFilters(), status: 'expired' } : { search: '', type: 'all', source: 'all', status: 'expired', size: 'all' };
      if (dom.fileSearch) dom.fileSearch.value = '';
      if (dom.fileTypeFilter) dom.fileTypeFilter.value = 'all';
      if (dom.fileSourceFilter) dom.fileSourceFilter.value = 'all';
      if (dom.fileStatusFilter) dom.fileStatusFilter.value = 'expired';
      if (dom.fileSizeFilter) dom.fileSizeFilter.value = 'all';
      renderFilteredFiles();
      selectedFileIds.clear();
      for (const file of visibleFiles) selectedFileIds.add(file.id);
      syncFileSelectionUI();
    });
  }

  if (dom.batchDeleteFilesBtn) {
    dom.batchDeleteFilesBtn.addEventListener('click', () => {
      const targets = visibleFiles.filter((file) => selectedFileIds.has(file.id));
      openBatchDeleteModal(targets);
    });
  }

  if (dom.deleteMatchingFilesBtn) {
    dom.deleteMatchingFilesBtn.addEventListener('click', () => {
      openBatchDeleteModal([...visibleFiles]);
    });
  }

  async function showShareResult(sent, requested = 0) {
    if (!sent?.length) {
      if (requested) showToast('Could not read the dropped files. Try Share File with Mobile.', 'error');
      return;
    }
    await refreshFiles();
    await refreshStorageUsage();
    if (sent.length < requested) {
      showToast(`${sent.length} of ${requested} files ready to share. ${requested - sent.length} skipped.`, 'error');
    } else {
      showToast(`${sent.length} ${sent.length === 1 ? 'file' : 'files'} ready to share`);
    }
  }

  async function triggerSelectAndSendFiles() {
    if (!dom.sendFilesBtn || dom.sendFilesBtn.disabled) return;
    dom.sendFilesBtn.disabled = true;
    dom.sendFilesBtn.setAttribute('aria-busy', 'true');
    try {
      const sent = await window.quickclip.selectAndSendFiles();
      await showShareResult(sent);
    } catch (err) {
      console.error('Failed to share files:', err);
      showToast(cleanIpcError(err, 'Failed to share file'), 'error');
    } finally {
      dom.sendFilesBtn.disabled = false;
      dom.sendFilesBtn.removeAttribute('aria-busy');
    }
  }

  if (dom.sendFilesBtn) {
    dom.sendFilesBtn.addEventListener('click', triggerSelectAndSendFiles);
  }

  if (dom.fileDropzone) {
    dom.fileDropzone.addEventListener('click', triggerSelectAndSendFiles);
    dom.fileDropzone.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        triggerSelectAndSendFiles();
      }
    });
    ['dragenter', 'dragover'].forEach((evt) => {
      dom.fileDropzone.addEventListener(evt, (event) => {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        dom.fileDropzone.classList.add('drag-over');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      dom.fileDropzone.addEventListener(evt, (event) => {
        event.preventDefault();
        dom.fileDropzone.classList.remove('drag-over');
      });
    });
    dom.fileDropzone.addEventListener('drop', async (event) => {
      // Electron's context bridge preserves File objects but loses the FileList
      // wrapper. Snapshot the files while the drop event still grants access.
      const files = Array.from(event.dataTransfer?.files || []);
      if (!files.length) {
        showToast('Drop files from File Explorer or click to choose files.', 'error');
        return;
      }
      try {
        const sent = await window.quickclip.shareDroppedFiles(files);
        await showShareResult(sent, files.length);
      } catch (err) {
        showToast(cleanIpcError(err, 'Failed to share dropped file'), 'error');
      }
    });
  }

  // ---------- Accordion Toggle ----------
  if (dom.setupToggle) {
    dom.setupToggle.addEventListener('click', () => {
      const expanded = dom.setupToggle.getAttribute('aria-expanded') === 'true';
      dom.setupToggle.setAttribute('aria-expanded', String(!expanded));
      if (dom.setupContent) {
        dom.setupContent.classList.toggle('open', !expanded);
        dom.setupContent.inert = expanded;
      }
    });
  }

  // ---------- CA Certificate Download ----------
  if (dom.downloadCaBtn) {
    dom.downloadCaBtn.addEventListener('click', async () => {
      try {
        const success = await window.quickclip.downloadCACert();
        if (success) showToast('CA Certificate saved and opened!');
      } catch (err) {
        console.error('Failed to download CA certificate:', err);
        showToast('Failed to save certificate', 'error');
      }
    });
  }

  // ---------- Real-time Listeners ----------
  function setupEventListeners() {
    window.quickclip.onClipboardChange?.(() => {
      refreshHistory();
      refreshStorageUsage();
    });
    window.quickclip.onDeviceConnect?.(() => {
      refreshStatus();
      refreshDevices();
    });
    window.quickclip.onDeviceDisconnect?.(() => {
      refreshStatus();
      refreshDevices();
    });
    window.quickclip.onFileReceived?.((file) => {
      refreshFiles();
      refreshStorageUsage();
      const fileName = file && file.name ? file.name : 'New file';
      showToast(`File available: ${fileName}`);
    });
    window.quickclip.onSyncPauseChange?.((paused) => {
      renderPauseState(paused);
    });
    window.quickclip.onNetworkChange?.((moved) => {
      refreshStatus();
      refreshNetworkAdapters();
      // The old code no longer works, so replace one that is on screen.
      if (moved && pairingExpiresAt) loadQRCode();
    });
  }

  // ---------- Utility Helpers ----------
  function pairedLabel(device) {
    const date = new Date(device.pairedAt);
    if (!Number.isFinite(date.getTime())) return 'Paired';
    return 'Paired ' + date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function escapeHTML(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  function escapeAttr(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function truncate(str, max) {
    if (str.length <= max) return str;
    return str.slice(0, max) + '…';
  }

  // ---------- Theme Toggle ----------
  function initThemeToggle() {
    const toggle = $('#themeToggle');
    if (!toggle) return;
    const saved = localStorage.getItem('quickclip-theme');
    if (saved === 'dark') document.documentElement.classList.add('dark-mode');
    toggle.addEventListener('click', () => {
      document.documentElement.classList.toggle('dark-mode');
      const isDark = document.documentElement.classList.contains('dark-mode');
      localStorage.setItem('quickclip-theme', isDark ? 'dark' : 'light');
    });
  }

  // ---------- Auto-refresh (paused while hidden in tray) ----------
  function refreshVisibleState() {
    refreshStatus();
    refreshFiles();
    refreshHistory();
    refreshDevices();
    refreshStorageUsage();
  }

  function startAutoRefresh() {
    setInterval(() => {
      if (document.hidden) return;
      refreshVisibleState();
    }, 5000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshVisibleState();
    });
  }

  // ---------- Initialise ----------
  async function init() {
    switchTab('pair');
    if (dom.setupContent) dom.setupContent.inert = true;
    await Promise.all([
      refreshStatus(),
      refreshHistory(),
      refreshFiles(),
      refreshSettings(),
      refreshNetworkAdapters(),
    ]);
    setupEventListeners();
    startAutoRefresh();
    initThemeToggle();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
