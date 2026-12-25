/* ═══════════════════════════════════════════════════════════
   QuickClip PWA — Application Logic
   ═══════════════════════════════════════════════════════════ */

(() => {
  'use strict';

  // ─── State ───
  let ws = null;
  let serverIp = '';
  let serverPort = '';
  let authToken = '';
  let connected = false;
  let reconnectDelay = 1000;
  let reconnectTimer = null;
  let pingInterval = null;
  let pongTimeout = null;
  let expectingBinary = null; // { type, size, meta }
  const clipboardItems = [];
  const fileItems = [];
  let settings = { canView: false, syncText: false, syncImages: false, syncFiles: false, paused: false,
    clipboardTtlMinutes: 15, fileTtlHours: 24, maxHistory: 50, maxTextBytes: 1048576, maxImageBytes: 20971520 };
  let sending = false;
  let readingClipboard = false;
  let uploadInProgress = false;
  let lastFilesSignature = null;
  let historyRequest = 0;
  let historyRevision = 0;

  // ─── DOM Refs ───
  const $ = (sel) => document.querySelector(sel);
  const statusDot = $('#status-dot');
  const statusText = $('#status-text');
  const overlay = $('#connection-overlay');
  const overlayStatus = $('#overlay-status');
  const btnSendClipboard = $('#btn-send-clipboard');
  const btnSendFile = $('#btn-send-file');
  const fileInput = $('#file-input');
  const clipboardList = $('#clipboard-list');
  const filesList = $('#files-list');
  const clipboardEmpty = $('#clipboard-empty');
  const filesEmpty = $('#files-empty');
  const clipboardCount = $('#clipboard-count');
  const filesCount = $('#files-count');
  const uploadProgress = $('#upload-progress');
  const uploadFilename = $('#upload-filename');
  const uploadPercent = $('#upload-percent');
  const uploadBarFill = $('#upload-bar-fill');
  const tabBtns = document.querySelectorAll('.tab-btn');
  const tabPanels = document.querySelectorAll('.tab-panel');
  const deliveryStatus = $('#delivery-status');
  const retryClipboard = $('#retry-clipboard');
  const delivery = QuickClipDelivery.createDelivery({
    send(message, buffer) {
      if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error('Reconnect to Windows, then retry');
      ws.send(JSON.stringify(message));
      if (buffer) ws.send(buffer);
    },
    onState({ state, error }) {
      sending = state === 'sending';
      retryClipboard.hidden = state !== 'unconfirmed';
      deliveryStatus.textContent = state === 'sending' ? 'Sending…' : state === 'sent' ? 'Sent to Windows' : error;
      if (state === 'sent') { animateSentButton(btnSendClipboard); showToast('✓ Clipboard received by Windows', 'success'); }
      updateConnectionUI(connected);
    },
  });
  retryClipboard.addEventListener('click', () => delivery.retry());

  function beginTransfer(type, content) {
    if (settings.paused || !settings[type === 'image' ? 'syncImages' : 'syncText']) {
      showToast('This clipboard type is disabled or sync is paused on Windows', 'error'); return;
    }
    const size = type === 'image' ? content.byteLength : new TextEncoder().encode(content).length;
    if (size > settings[type === 'image' ? 'maxImageBytes' : 'maxTextBytes']) {
      showToast('Clipboard exceeds the size limit; send large images as files', 'error'); return;
    }
    const message = { id: crypto.randomUUID(), type: `clipboard-${type}` };
    if (type === 'text') message.content = content;
    else message.size = size;
    delivery.start(message, type === 'image' ? content : undefined);
  }

  // ═══════════════════════════════════════════════════════
  // Connection Management
  // ═══════════════════════════════════════════════════════

  async function loadConnectionInfo() {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const scannedInvitation = params.get('invitation');
    if (scannedInvitation) sessionStorage.setItem('quickclip_pending_invitation', scannedInvitation);
    const invitation = scannedInvitation || sessionStorage.getItem('quickclip_pending_invitation');
    serverIp = window.location.hostname;
    serverPort = window.location.port || (window.location.protocol === 'https:' ? '443' : '80');
    window.history.replaceState({}, '', window.location.pathname);
    authToken = localStorage.getItem('quickclip_device_token') || '';
    localStorage.removeItem('quickclip_token');
    if (invitation) {
      try {
        const pair = async (passcode) => {
          const response = await fetch('/api/pair', { method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // `replaces` lets Windows swap this browser's previous entry for the new one
            // instead of listing the same browser twice.
            body: JSON.stringify({ invitation, passcode, name: QuickClipDevice.currentDeviceLabel(), replaces: authToken || undefined }) });
          const result = await response.json();
          if (result.passcodeRequired) return result;
          if (!response.ok) {
            const err = new Error(result.error || 'Pairing failed');
            err.status = response.status;
            throw err;
          }
          return result;
        };
        let result = await pair();
        if (result.passcodeRequired) {
          overlayStatus.textContent = 'Password required to join';
          $('.overlay-title').textContent = 'Join QuickClip';
          const form = $('#pairing-form'), input = $('#pairing-passcode');
          form.hidden = false;
          overlay.classList.remove('hidden');
          result = await new Promise((resolve, reject) => {
            form.onsubmit = async (event) => {
              event.preventDefault();
              const button = form.querySelector('button');
              button.disabled = true;
              try {
                const attempt = await pair(input.value);
                if (attempt.passcodeRequired) { $('#pairing-error').textContent = attempt.error || 'Enter your password'; input.select(); }
                else { form.hidden = true; input.value = ''; resolve(attempt); }
              } catch (err) {
                if (err.status === 401 || err.status === 409) {
                  sessionStorage.removeItem('quickclip_pending_invitation');
                  form.hidden = true;
                  input.value = '';
                  $('#pairing-error').textContent = '';
                  reject(err);
                } else {
                  $('#pairing-error').textContent = err.message;
                }
              }
              finally { button.disabled = false; }
            };
          });
        }
        authToken = result.token;
        localStorage.setItem('quickclip_device_token', authToken);
        sessionStorage.removeItem('quickclip_pending_invitation');
      } catch (err) {
        if (err.status === 401 || err.status === 409) sessionStorage.removeItem('quickclip_pending_invitation');
        // A bad code must not lock out a phone whose existing pairing still works.
        if (authToken) { showToast(err.message, 'error'); return true; }
        overlayStatus.textContent = err.message;
        return false;
      }
    }
    return true;
  }

  function clearRemoteItems() {
    FilePreview.closeAll();
    historyRequest++;
    lastFilesSignature = null;
    clipboardItems.forEach(releaseItem);
    clipboardItems.length = 0;
    fileItems.length = 0;
    renderClipboardList(); renderFilesList();
  }

  function connectWebSocket() {
    if (!serverIp || !serverPort || !authToken) {
      overlayStatus.textContent = 'No connection info. Scan QR code from Windows app.';
      return;
    }

    if (ws && ws.readyState === WebSocket.OPEN) {
      return;
    }

    // Force-close any socket stuck in CONNECTING state
    if (ws && ws.readyState === WebSocket.CONNECTING) {
      try { ws.close(); } catch (_) { /* ignore */ }
      ws = null;
    }

    overlayStatus.textContent = `Connecting to ${serverIp}:${serverPort}…`;
    $('.overlay-title').textContent = 'Connecting to QuickClip';

    try {
      // The credential travels as a WebSocket subprotocol, never in the URL.
      ws = new WebSocket(`wss://${serverIp}:${serverPort}`, ['quickclip.v1', 'quickclip.auth.' + authToken]);
      ws.binaryType = 'arraybuffer';
    } catch (e) {
      console.error('WebSocket creation failed:', e);
      scheduleReconnect();
      return;
    }

    const socket = ws;

    // Timeout: if TLS handshake or connection hangs for 10s, force reconnect
    const connectTimeout = setTimeout(() => {
      if (ws === socket && socket.readyState === WebSocket.CONNECTING) {
        console.warn('WebSocket connection timed out — retrying');
        try { socket.close(); } catch (_) { /* ignore */ }
      }
    }, 10000);

    ws.onopen = () => {
      clearTimeout(connectTimeout);
      if (ws !== socket) return;
      connected = true;
      reconnectDelay = 1000;
      updateConnectionUI(true);
      startPingLoop();
    };

    ws.onclose = (event) => {
      clearTimeout(connectTimeout);
      if (ws !== socket) return;
      connected = false;
      settings = { ...settings, canView: false, syncText: false, syncImages: false, syncFiles: false };
      clearRemoteItems();
      updateConnectionUI(false);
      stopPingLoop();
      delivery.disconnect();
      expectingBinary = null;

      if (event && [4001, 4003].includes(event.code)) {
        clearTimeout(reconnectTimer);
        if (event.code === 4001) { authToken = ''; localStorage.removeItem('quickclip_device_token'); }
        if (event.code === 4003) {
          clearTimeout(reconnectTimer);
          overlayStatus.textContent = 'Access is off on Windows. Waiting for access to be enabled…';
          reconnectTimer = setTimeout(connectWebSocket, 5000);
        } else {
          clearTimeout(reconnectTimer);
          overlayStatus.textContent = 'Device access was removed. Generate a new pairing code on Windows.';
        }
        return;
      } else if (event && event.code === 1006) {
        scheduleReconnect('Connection lost. Check the PC address, shared Wi-Fi, firewall or guest-network isolation, and iPhone certificate trust.');
        return;
      }

      scheduleReconnect();
    };

    ws.onerror = (err) => {
      console.error('WebSocket error:', err);
    };

    ws.onmessage = (event) => {
      if (ws !== socket) return;
      if (event.data instanceof ArrayBuffer) {
        handleBinaryMessage(event.data);
      } else {
        handleTextMessage(event.data);
      }
    };
  }

  function handleTextMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    switch (msg.type) {
      case 'transfer-result':
        delivery.receive(msg);
        break;
      case 'settings': {
        const couldView = settings.canView;
        settings = { ...settings, ...msg.settings };
        if (!settings.canView) clearRemoteItems();
        else if (!couldView) fetchInitialState();
        while (clipboardItems.length > settings.maxHistory) releaseItem(clipboardItems.pop());
        renderClipboardList();
        updateConnectionUI(connected);
        break;
      }
      case 'history-changed':
        historyRevision++;
        fetchInitialState();
        break;
      case 'clipboard-image-available':
        if (!settings.canView) break;
        historyRevision++;
        addClipboardItem({ ...msg, type: 'image', url: msg.thumbnail });
        showToast('🖼️ Image received', 'success');
        notifyTab('clipboard');
        break;
      case 'clipboard-text':
        if (!settings.canView) break;
        historyRevision++;
        addClipboardItem({ ...msg, type: 'text', timestamp: msg.timestamp || Date.now() });
        showToast('📋 Clipboard received', 'success');
        notifyTab('clipboard');
        break;

      case 'clipboard-image':
        if (!settings.canView) break;
        // Next binary frame will be the image data
        expectingBinary = { type: 'clipboard-image', size: msg.size };
        break;

      case 'file-available':
        if (!settings.canView) break;
        historyRevision++;
        addFileItem({ id: msg.id, name: msg.name, size: msg.size, timestamp: Date.now() });
        showToast(`📁 File: ${msg.name}`, 'success');
        notifyTab('files');
        break;

      case 'pong':
        clearTimeout(pongTimeout);
        break;
    }
  }

  function handleBinaryMessage(buffer) {
    if (settings.canView && expectingBinary && expectingBinary.type === 'clipboard-image') {
      const blob = new Blob([buffer], { type: 'image/png' });
      const url = URL.createObjectURL(blob);
      addClipboardItem({ type: 'image', blob, url, timestamp: Date.now() });
      showToast('🖼️ Image received', 'success');
      notifyTab('clipboard');
      expectingBinary = null;
    }
  }

  function scheduleReconnect(reason = '') {
    clearTimeout(reconnectTimer);
    overlayStatus.textContent = `${reason ? reason + ' ' : ''}Reconnecting in ${Math.round(reconnectDelay / 1000)}s…`;
    reconnectTimer = setTimeout(() => {
      connectWebSocket();
    }, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 30000);
  }

  // The retry delay can reach 30 s. Returning to the page or regaining Wi-Fi retries at once.
  function checkConnectionNow() {
    if (document.hidden || !authToken) return;
    if (connected) { sendPing(); return; } // the socket may have died while the phone was locked
    if (ws && ws.readyState === WebSocket.CONNECTING) return;
    clearTimeout(reconnectTimer);
    reconnectDelay = 1000;
    connectWebSocket();
  }

  function updateConnectionUI(isConnected) {
    if (isConnected) {
      statusDot.classList.add('connected');
      statusText.textContent = 'Connected';
      overlay.classList.add('hidden');
      btnSendClipboard.disabled = sending || readingClipboard || settings.paused || (!settings.syncText && !settings.syncImages);
      btnSendFile.disabled = uploadInProgress || settings.paused || !settings.syncFiles;
      statusText.textContent = settings.paused ? 'Sync paused on Windows' : 'Connected';
      btnSendClipboard.classList.add('pulse-anim');
    } else {
      statusDot.classList.remove('connected');
      statusText.textContent = 'Disconnected';
      overlay.classList.remove('hidden');
      btnSendClipboard.disabled = true;
      btnSendFile.disabled = true;
      btnSendClipboard.classList.remove('pulse-anim');
    }
  }

  // ─── Initial State Hydration ───
  async function fetchInitialState() {
    if (!connected || !settings.canView) return;
    const request = ++historyRequest;
    const revision = historyRevision;
    const base = `https://${serverIp}:${serverPort}`;
    const headers = { 'Authorization': `Bearer ${authToken}` };

    // Fetch clipboard history
    try {
      const res = await fetch(`${base}/api/history`, { headers });
      if (request !== historyRequest) return;
      if (res.status === 401 || res.status === 403) { clearRemoteItems(); return; }
      if (res.ok) {
        const history = await res.json();
        if (request !== historyRequest) return;
        if (revision !== historyRevision) { fetchInitialState(); return; }
        clipboardItems.forEach(releaseItem);
        clipboardItems.length = 0;
        for (const item of history.slice().reverse()) addClipboardItem({ ...item, url: item.thumbnail }, false);
        renderClipboardList();
      }
    } catch (err) {
      console.warn('Failed to fetch clipboard history:', err);
    }

    if (request !== historyRequest) return;
    // Fetch file list
    try {
      const res = await fetch(`${base}/api/files`, { headers });
      if (request !== historyRequest) return;
      if (res.status === 401 || res.status === 403) { clearRemoteItems(); return; }
      if (res.ok) {
        const files = await res.json();
        if (request !== historyRequest) return;
        if (revision !== historyRevision) { fetchInitialState(); return; }
        fileItems.length = 0;
        for (const file of files) {
          addFileItem({
            id: file.id,
            name: file.name,
            size: file.size,
            available: file.available,
            timestamp: file.timestamp || Date.now(),
          }, false);
        }
        renderFilesList();
      }
    } catch (err) {
      console.warn('Failed to fetch file list:', err);
    }
  }

  // ─── Keepalive ───
  function sendPing() {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    wsSend({ type: 'ping' });
    clearTimeout(pongTimeout);
    pongTimeout = setTimeout(() => {
      // No pong received — force reconnect
      if (ws) ws.close();
    }, 10000);
  }

  function startPingLoop() {
    stopPingLoop();
    pingInterval = setInterval(sendPing, 25000);
  }

  function stopPingLoop() {
    clearInterval(pingInterval);
    clearTimeout(pongTimeout);
    pingInterval = null;
    pongTimeout = null;
  }

  function wsSend(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(obj));
        return true;
      } catch (err) {
        console.error('WebSocket send failed:', err);
      }
    }
    return false;
  }

  // ═══════════════════════════════════════════════════════
  // Clipboard Operations
  // ═══════════════════════════════════════════════════════

  async function sendClipboard() {
    if (readingClipboard || sending) return;
    readingClipboard = true;
    updateConnectionUI(connected);
    // Use a single navigator.clipboard.read() call to avoid triggering
    // iOS's "Allow Paste?" permission dialog twice (once for readText,
    // again for read). We inspect the returned item types to determine
    // whether the content is text or an image.
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        // Check for image first (more specific)
        const imageType = item.types.find(t => t.startsWith('image/'));
        if (imageType) {
          const blob = await item.getType(imageType);
          const buffer = await blob.arrayBuffer();
          beginTransfer('image', buffer);
          return;
        }

        // Then check for text
        if (item.types.includes('text/plain')) {
          const blob = await item.getType('text/plain');
          const text = await blob.text();
          if (text && text.trim()) {
            beginTransfer('text', text);
            return;
          }
        }
      }
      showToast('Clipboard is empty', 'error');
    } catch (err) {
      // Fallback for browsers that don't support clipboard.read()
      // (or if the user denied permission)
      try {
        const text = await navigator.clipboard.readText();
        if (text && text.trim()) {
          beginTransfer('text', text);
          return;
        }
      } catch (_) { /* ignore fallback failure too */ }

      showToast('Clipboard not accessible — tap and try again', 'error');
    } finally {
      readingClipboard = false;
      updateConnectionUI(connected);
    }
  }

  async function copyClipboardItem(item, element) {
    try {
      if (item.type === 'text') {
        await navigator.clipboard.writeText(item.content);
      } else if (item.type === 'image') {
        // MUST use the Promise pattern to avoid gesture expiration on iOS
        const blobPromise = item.blob ? Promise.resolve(item.blob) : fetch(`/api/clipboard-images/${encodeURIComponent(item.id)}`, {
          headers: { Authorization: `Bearer ${authToken}` },
        }).then((res) => { if (!res.ok) throw new Error('Image expired'); return res.blob(); });
        await navigator.clipboard.write([
          new ClipboardItem({ 'image/png': blobPromise })
        ]);
      }
      element.classList.add('copied');
      setTimeout(() => element.classList.remove('copied'), 400);
      showToast('✓ Copied!', 'success');
    } catch (err) {
      console.error('Copy failed:', err);
      showToast('Copy failed — the item may have expired; refresh and try again', 'error');
    }
  }

  // ═══════════════════════════════════════════════════════
  // File Operations
  // ═══════════════════════════════════════════════════════

  function triggerFilePicker() {
    if (uploadInProgress) return;
    fileInput.click();
  }

  const MAX_UPLOAD_BYTES = 500 * 1024 * 1024; // same limit as /api/upload in server.js

  async function uploadFile(file) {
    if (uploadInProgress) {
      showToast('Wait for the current upload to finish', 'error');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      showToast('File exceeds the 500 MB limit', 'error');
      return;
    }
    uploadInProgress = true;
    btnSendFile.disabled = true;
    const finishUpload = () => {
      uploadInProgress = false;
      btnSendFile.disabled = !(connected && !settings.paused && settings.syncFiles);
    };

    const formData = new FormData();
    formData.append('file', file);

    uploadFilename.textContent = file.name;
    uploadPercent.textContent = '0%';
    uploadBarFill.style.width = '0%';
    uploadProgress.classList.remove('hidden');

    try {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `https://${serverIp}:${serverPort}/api/upload`);
      xhr.setRequestHeader('Authorization', `Bearer ${authToken}`);
      // No total time limit: a slow upload may take long, but one with no progress for 60 s is abandoned.
      let stallTimer;
      const watchStall = () => { clearTimeout(stallTimer); stallTimer = setTimeout(() => xhr.abort(), 60000); };
      xhr.onabort = () => {
        showToast('Upload stalled; check Windows before retrying', 'error');
        uploadProgress.classList.add('hidden');
      };
      xhr.onloadend = () => {
        clearTimeout(stallTimer);
        finishUpload();
      };

      xhr.upload.onprogress = (e) => {
        watchStall();
        if (e.lengthComputable) {
          const pct = Math.round((e.loaded / e.total) * 100);
          uploadPercent.textContent = `${pct}%`;
          uploadBarFill.style.width = `${pct}%`;
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          showToast(`✓ "${file.name}" sent!`, 'success');
          animateSentButton(btnSendFile);
        } else {
          let message = 'Upload failed';
          try { message = JSON.parse(xhr.responseText).error || message; } catch (_) { /* non-JSON response */ }
          showToast(message, 'error');
        }
        setTimeout(() => uploadProgress.classList.add('hidden'), 1500);
      };

      xhr.onerror = () => {
        showToast('Upload error', 'error');
        uploadProgress.classList.add('hidden');
      };

      xhr.send(formData);
      watchStall();
    } catch (err) {
      finishUpload();
      console.error('Upload failed:', err);
      showToast('Upload failed', 'error');
      uploadProgress.classList.add('hidden');
    }
  }

  async function downloadFile(fileItem) {
    if (fileItem.available === false) { showToast('This file is no longer on Windows', 'error'); return; }
    // A short-lived ticket keeps pairing credentials out of download URLs.
    let downloadUrl;
    try {
      const response = await fetch('/api/download-ticket', {
        method: 'POST', headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'file', id: fileItem.id }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      downloadUrl = result.url;
    } catch (err) { showToast(err.message || 'Download unavailable', 'error'); return; }
    const MAX_SHARE_SIZE = 25 * 1024 * 1024; // 25 MB

    // Try Web Share API for small files (needs a File object in memory)
    if (navigator.share && navigator.canShare && fileItem.size && fileItem.size < MAX_SHARE_SIZE) {
      try {
        const response = await fetch(downloadUrl);
        if (!response.ok) throw new Error('Download expired');
        const blob = await response.blob();
        const file = new File([blob], fileItem.name, { type: blob.type });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: fileItem.name });
          return;
        }
      } catch (err) {
        if (err.name === 'AbortError') return; // the user closed the share sheet
        /* otherwise fall through to direct download */
      }
    }

    // Direct download — uses a plain <a> link so Safari streams to disk
    // without buffering in JS memory. Works for any file size.
    try {
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = fileItem.name;
      // Some iOS Safari versions need the element in the DOM to trigger download
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      showToast(`⬇ Downloading "${fileItem.name}"`, 'success');
    } catch (err) {
      console.error('Download failed:', err);
      showToast('Download failed', 'error');
    }
  }

  // ═══════════════════════════════════════════════════════
  // UI Rendering
  // ═══════════════════════════════════════════════════════

  function addClipboardItem(item, render = true) {
    if (item.id && clipboardItems.some((entry) => entry.id === item.id)) return;
    clipboardItems.unshift(item);
    if (clipboardItems.length > settings.maxHistory) releaseItem(clipboardItems.pop());
    if (render) renderClipboardList();
  }

  function releaseItem(item) {
    if (item?.url?.startsWith('blob:')) URL.revokeObjectURL(item.url);
  }

  function addFileItem(item, render = true) {
    // Don't add duplicates
    if (fileItems.some(f => f.id === item.id)) return;
    fileItems.unshift(item);
    if (render) renderFilesList();
  }

  function renderClipboardList() {
    clipboardCount.textContent = clipboardItems.length;
    clipboardList.querySelectorAll('.item-card, .clipboard-item').forEach(el => el.remove());

    if (clipboardItems.length === 0) {
      clipboardEmpty.style.display = '';
      return;
    }

    clipboardEmpty.style.display = 'none';

    clipboardItems.forEach((item, index) => {
      const el = document.createElement('div');
      el.className = 'item-card';
      el.style.animationDelay = `${index * 0.04}s`;

      const iconClass = item.type === 'image' ? 'image-thumb' : 'text-icon';
      const iconSvg = item.type === 'image'
        ? `<img src="${escapeHtml(item.url || '').replace(/"/g, '&quot;')}" alt="thumb">`
        : `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
             <line x1="17" y1="10" x2="3" y2="10"/>
             <line x1="21" y1="6" x2="3" y2="6"/>
             <line x1="21" y1="14" x2="3" y2="14"/>
             <line x1="17" y1="18" x2="3" y2="18"/>
           </svg>`;

      let previewHtml = item.type === 'image'
        ? '<em class="image-description">Image payload</em>'
        : escapeHtml(item.content.substring(0, 150));

      el.innerHTML = `
        <div class="item-icon ${iconClass}">${iconSvg}</div>
        <div class="item-body">
          <div class="item-text">${previewHtml}</div>
          <div class="item-meta">
            <span class="item-time" data-timestamp="${Number(item.timestamp)}">${formatTime(item.timestamp)}</span>
          </div>
        </div>
        <button class="item-action-btn">Copy</button>
      `;

      el.addEventListener('click', () => copyClipboardItem(item, el));
      clipboardList.insertBefore(el, clipboardEmpty);
    });
  }

  function renderFilesList() {
    filesCount.textContent = fileItems.length;
    const signature = fileItems.map((f) => `${f.id}:${f.name}:${f.size}:${f.available !== false}`).join('|');
    if (fileItems.length > 0 && signature === lastFilesSignature && filesList.querySelector('.item-card')) {
      filesEmpty.style.display = 'none';
      return;
    }
    lastFilesSignature = fileItems.length > 0 ? signature : null;

    filesList.querySelectorAll('.item-card, .file-item').forEach(el => el.remove());
    if (fileItems.length === 0) {
      filesEmpty.style.display = '';
      return;
    }

    filesEmpty.style.display = 'none';

    fileItems.forEach((item, index) => {
      const el = document.createElement('div');
      el.className = 'item-card file-preview-row';
      el.style.animationDelay = `${index * 0.04}s`;

      const ext = getFileExtension(item.name);
      const extKey = String(ext || '').toLowerCase();
      const extCls = extKey === 'pdf' ? 'ext-pdf'
        : ['mp4', 'mov', 'webm', 'mkv', 'avi', 'mp3', 'wav', 'm4a', 'flac', 'ogg'].includes(extKey) ? 'ext-media'
        : ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'heic'].includes(extKey) ? 'ext-img'
        : ['txt', 'md', 'csv', 'json', 'log', 'docx', 'xlsx', 'pptx'].includes(extKey) ? 'ext-doc'
        : ['zip', 'tar', 'gz', '7z', 'rar'].includes(extKey) ? 'ext-zip' : '';

      el.innerHTML = `
        <div class="item-icon ${extCls}"><span>${escapeHtml(ext)}</span></div>
        <div class="item-body">
          <div class="item-text">${escapeHtml(item.name)}</div>
          <div class="item-meta">
            <span>${formatSize(item.size)}</span>
            <span>·</span>
            <span class="item-time" data-timestamp="${Number(item.timestamp || Date.now())}">${formatTime(item.timestamp || item.date || Date.now())}</span>
          </div>
        </div>
        <button class="item-action-btn" aria-label="Download" ${item.available === false ? 'disabled' : ''}>${item.available === false ? 'Unavailable' : 'Save'}</button>
      `;

      FilePreview.attach(el.querySelector('.item-icon'), item, async signal => {
        const response = await fetch(`/api/files/${encodeURIComponent(item.id)}`, {
          headers: { Authorization: `Bearer ${authToken}` }, signal
        });
        if (!response.ok) throw new Error('Preview unavailable');
        const info = FilePreview.profile(item);
        if (!info || Number(response.headers.get('Content-Length')) > info.limit) throw new Error('File too large');
        return response.blob();
      });
      el.addEventListener('click', () => downloadFile(item));
      filesList.insertBefore(el, filesEmpty);
    });
  }

  // ═══════════════════════════════════════════════════════
  // Tab Navigation
  // ═══════════════════════════════════════════════════════

  function switchTab(tabName) {
    tabBtns.forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
      // Clear notification dot when switching to that tab
      if (btn.dataset.tab === tabName) {
        const notif = btn.querySelector('.tab-notif');
        if (notif) notif.classList.remove('show');
      }
    });
    tabPanels.forEach(panel => {
      panel.classList.toggle('active', panel.id === `tab-${tabName}`);
    });
  }

  function notifyTab(tabName) {
    const activeBtn = document.querySelector('.tab-btn.active');
    if (activeBtn && activeBtn.dataset.tab === tabName) return; // Already on this tab

    const btn = document.querySelector(`.tab-btn[data-tab="${tabName}"]`);
    if (!btn) return;

    let notif = btn.querySelector('.tab-notif');
    if (!notif) {
      notif = document.createElement('span');
      notif.className = 'tab-notif';
      btn.appendChild(notif);
    }
    notif.classList.add('show');
  }

  // ═══════════════════════════════════════════════════════
  // UI Helpers
  // ═══════════════════════════════════════════════════════

  function showToast(message, type = '') {
    const container = $('#toast-container');
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => {
      toast.classList.add('dismiss');
      toast.addEventListener('animationend', () => toast.remove(), { once: true });
      setTimeout(() => toast.remove(), 300);
    }, 2200);
  }

  function animateSentButton(btn) {
    if (!btn) return;
    btn.classList.add('sent-flash', 'sent');
    setTimeout(() => btn.classList.remove('sent-flash', 'sent'), 600);
  }

  function formatTime(timestamp) {
    const diff = Date.now() - timestamp;
    const secs = Math.floor(diff / 1000);
    if (secs < 5) return 'Just now';
    if (secs < 60) return `${secs}s ago`;
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    return new Date(timestamp).toLocaleDateString();
  }

  function formatSize(bytes) {
    if (bytes == null) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
    return `${(bytes / 1073741824).toFixed(2)} GB`;
  }

  function getFileExtension(filename) {
    const parts = filename.split('.');
    if (parts.length < 2) return '?';
    return parts.pop().substring(0, 4);
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // Keep timestamps live
  function pruneExpiredItems() {
    const now = Date.now();
    const before = clipboardItems.length + fileItems.length;
    for (let i = clipboardItems.length - 1; i >= 0; i--) {
      if (clipboardItems[i].timestamp + settings.clipboardTtlMinutes * 60000 <= now) releaseItem(clipboardItems.splice(i, 1)[0]);
    }
    for (let i = fileItems.length - 1; i >= 0; i--) {
      if (fileItems[i].timestamp + settings.fileTtlHours * 3600000 <= now) fileItems.splice(i, 1);
    }
    if (before !== clipboardItems.length + fileItems.length) { renderClipboardList(); renderFilesList(); }
  }
  function startTimestampUpdater() {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) pruneExpiredItems(); });
    setInterval(() => {
      pruneExpiredItems();
      document.querySelectorAll('.item-time').forEach((el) => {
        el.textContent = formatTime(Number(el.dataset.timestamp));
      });
    }, 5000);
  }

  // ═══════════════════════════════════════════════════════
  // Service Worker Registration
  // ═══════════════════════════════════════════════════════

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/service-worker.js').catch((err) => {
        console.warn('Service worker registration failed:', err);
      });
    }
  }

  // ═══════════════════════════════════════════════════════
  // Ripple Effect
  // ═══════════════════════════════════════════════════════

  function addRipple(event) {
    const el = event.currentTarget;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const rect = el.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height) * 2;
    const clientX = event.clientX || (event.touches && event.touches[0] ? event.touches[0].clientX : rect.left + rect.width / 2);
    const clientY = event.clientY || (event.touches && event.touches[0] ? event.touches[0].clientY : rect.top + rect.height / 2);
    const x = clientX - rect.left - size / 2;
    const y = clientY - rect.top - size / 2;

    const ripple = document.createElement('span');
    ripple.className = 'ripple-effect';
    ripple.style.width = ripple.style.height = `${size}px`;
    ripple.style.left = `${x}px`;
    ripple.style.top = `${y}px`;
    el.appendChild(ripple);

    ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
    setTimeout(() => ripple.remove(), 550);
  }

  function initRipples() {
    document.querySelectorAll('.btn-send-primary, .item-action-btn, .tab-btn').forEach((el) => {
      el.addEventListener('click', addRipple);
      el.addEventListener('touchstart', addRipple, { passive: true });
    });
  }

  // ═══════════════════════════════════════════════════════
  // Theme Toggle
  // ═══════════════════════════════════════════════════════

  function initThemeToggle() {
    const toggle = $('#pwa-theme-toggle');
    if (!toggle) return;

    const themeColor = document.querySelector('meta[name="theme-color"]');

    function applyTheme(isDark) {
      if (isDark) {
        document.documentElement.setAttribute('data-theme', 'dark');
      } else {
        document.documentElement.removeAttribute('data-theme');
      }

      if (themeColor) {
        themeColor.setAttribute('content', isDark ? '#30364a' : '#c8ccd4');
      }
    }

    // Restore saved theme
    const saved = localStorage.getItem('quickclip-pwa-theme');
    applyTheme(saved === 'dark');

    toggle.addEventListener('click', () => {
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      applyTheme(!isDark);
      localStorage.setItem('quickclip-pwa-theme', isDark ? 'light' : 'dark');
      // Haptic feedback on supported devices
      if (navigator.vibrate) {
        navigator.vibrate([10, 20, 10]);
      }
    });
  }

  // ═══════════════════════════════════════════════════════
  // Event Listeners
  // ═══════════════════════════════════════════════════════

  function bindEvents() {
    document.addEventListener('visibilitychange', checkConnectionNow);
    window.addEventListener('online', checkConnectionNow);
    window.addEventListener('pageshow', checkConnectionNow);

    // Send clipboard
    btnSendClipboard.addEventListener('click', () => {
      if (!connected) return;
      sendClipboard();
    });

    // Send file
    btnSendFile.addEventListener('click', () => {
      if (!connected) return;
      triggerFilePicker();
    });

    fileInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) {
        uploadFile(file);
        fileInput.value = ''; // Reset
      }
    });

    // Tab bar
    tabBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        switchTab(btn.dataset.tab);
      });
    });
  }

  // ═══════════════════════════════════════════════════════
  // Init
  // ═══════════════════════════════════════════════════════

  async function init() {
    registerServiceWorker();
    if (!await loadConnectionInfo()) return;
    bindEvents();
    startTimestampUpdater();
    connectWebSocket();
    initRipples();
    initThemeToggle();
  }

  // Boot
  window.addEventListener('hashchange', () => {
    if (new URLSearchParams(window.location.hash.slice(1)).has('invitation')) window.location.reload();
  });
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
