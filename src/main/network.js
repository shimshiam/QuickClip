'use strict';

const os = require('os');
const crypto = require('crypto');
const { isIPv4 } = require('net');

// ── Module state ────────────────────────────────────────────────────────────────
let bonjourInstance = null;
let publishedService = null;

// ── getLocalIP ──────────────────────────────────────────────────────────────────
/**
 * Rank likely LAN addresses ahead of virtual/VPN and link-local adapters.
 * Names are a heuristic, so every usable address remains available to select.
 */
function getNetworkInterfaces() {
  try {
    const candidates = [];
    for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
      for (const iface of addresses || []) {
        if (iface.internal || !['IPv4', 4].includes(iface.family) || !isIPv4(iface.address)) continue;
        const [a, b] = iface.address.split('.').map(Number);
        if (a === 0 || a === 127 || a >= 224) continue;
        const privateIP = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
        const virtual = /vethernet|hyper-v|wsl|docker|vmware|virtualbox|vbox|virtual|vpn|tailscale|zerotier|wireguard|openvpn|hamachi|tunnel|\btun\d*\b|\btap\b/i.test(name);
        const physical = /wi-?fi|wireless|wlan|ethernet|^en\d|^eth\d/i.test(name);
        let score = (privateIP ? 100 : 0) + (physical ? 20 : 0);
        if (virtual) score -= 1000;
        if (a === 100 && b >= 64 && b <= 127) score -= 1000;
        if (a === 169 && b === 254) score -= 2000;
        if (!candidates.some((entry) => entry.name === name && entry.address === iface.address)) {
          candidates.push({ name, address: iface.address, score });
        }
      }
    }
    // Stable ties avoid changing the pairing IP when OS enumeration order changes.
    return candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name) || a.address.localeCompare(b.address));
  } catch (err) {
    console.error('[Network] Failed to enumerate network interfaces:', err.message);
    return [];
  }
}

function selectNetworkInterface(candidates, preferred) {
  // Follow the selected adapter across DHCP changes; fall back if it disappears.
  return candidates.find((entry) => entry.name === preferred?.name && entry.address === preferred?.address)
    || candidates.find((entry) => entry.name === preferred?.name)
    || candidates[0];
}

function getLocalIP(preferred) {
  return selectNetworkInterface(getNetworkInterfaces(), preferred)?.address || '127.0.0.1';
}

/**
 * Pick the adapter a running server should be on; null means no usable network.
 * Working phones are tied to the current address, so it is kept while it exists
 * unless a better-ranked adapter or the user's chosen one appears. A lost LAN is
 * treated as offline, not moved to a VPN or virtual adapter nobody chose.
 * @param {{name: string, address: string}|null} preferred – the user's choice
 * @param {{name: string, address: string}|null} last – adapter last served on
 */
function followNetwork(preferred, last) {
  const candidates = getNetworkInterfaces();
  const best = selectNetworkInterface(candidates, preferred);
  if (!best) return null;
  const held = candidates.find((entry) => entry.address === last?.address);
  const chosen = best.name === preferred?.name;
  if (held && best.score <= held.score && !(chosen && held.name !== best.name)) return held;
  if (best.score >= 0 || chosen || !last || best.name === last.name) return best;
  return held || null;
}

/**
 * The name phones use for this PC, which outlives address changes. Windows answers
 * it over mDNS. Empty when the PC name is not a valid DNS label.
 * @returns {string} e.g. "my-pc.local"
 */
function getLocalName() {
  const name = os.hostname().toLowerCase();
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name) ? `${name}.local` : '';
}

// ── generateQRCode ──────────────────────────────────────────────────────────────
/**
 * Generates a QR-code data-URL (PNG) that encodes the server connection info.
 * @param {string} serverUrl  - e.g. "https://my-pc.local:8443"
 * @param {string} pairingToken
 * @returns {Promise<string>} Base-64 data URL
 */
async function generateQRCode(serverUrl, pairingToken) {
  try {
    const QRCode = require('qrcode');
    const pairingURL = new URL(serverUrl);
    pairingURL.hash = new URLSearchParams({ ip: pairingURL.hostname, port: pairingURL.port || '8443', invitation: pairingToken }).toString();
    const payload = pairingURL.href;
    const dataUrl = await QRCode.toDataURL(payload, {
      width: 256,
      margin: 2,
      color: {
        dark: '#000000',
        light: '#ffffff',
      },
    });
    return dataUrl;
  } catch (err) {
    console.error('[Network] QR code generation failed:', err.message);
    return '';
  }
}

// ── generatePairingToken ────────────────────────────────────────────────────────
/**
 * Returns a new cryptographically random UUID suitable for use as a pairing
 * token.
 * @returns {string}
 */
function generatePairingToken() {
  return crypto.randomUUID();
}

// ── mDNS (Bonjour) ─────────────────────────────────────────────────────────────
/**
 * Advertises QuickClip via mDNS / Bonjour on the selected adapter only, so it is
 * not announced on VPNs, virtual adapters, or other networks the PC is on.
 * @param {number} port
 * @param {string} address – IPv4 address of the selected adapter
 */
function startMDNS(port, address) {
  if (!isIPv4(address || '') || address.startsWith('127.')) {
    console.log('[Network] mDNS skipped: no LAN adapter selected');
    return;
  }
  try {
    const { Bonjour } = require('bonjour-service');
    bonjourInstance = new Bonjour({ interface: address }, (err) => {
      console.error('[Network] mDNS error:', err?.message || err);
    });
    bonjourInstance.server?.mdns?.on?.('error', (err) => {
      console.error('[Network] mDNS socket error:', err?.message || err);
    });
    publishedService = bonjourInstance.publish({
      // A name already in use on the network is silently not advertised, so two PCs need different ones.
      name: `QuickClip (${os.hostname().slice(0, 40)})`,
      type: 'https',
      port,
      disableIPv6: true,
    });
    // bonjour-service adds an address record for every adapter (VPNs, Hyper-V,
    // WSL...). Announce only the address the server actually listens on.
    const service = publishedService;
    const allRecords = service.records.bind(service);
    service.records = () => allRecords()
      .filter((record) => record.type !== 'A' && record.type !== 'AAAA')
      .concat(service.RecordA(service, address));
    console.log(`[Network] mDNS service published on port ${port}`);
  } catch (err) {
    console.error('[Network] Failed to start mDNS:', err.message);
  }
}

/**
 * Tears down the mDNS advertisement.
 */
function stopMDNS() {
  try {
    const service = publishedService;
    const instance = bonjourInstance;
    publishedService = null;
    bonjourInstance = null;
    let destroyed = false;
    const finish = () => {
      if (destroyed || !instance) return;
      destroyed = true;
      try { instance.destroy(); } catch (err) { console.error('[Network] Failed to destroy mDNS:', err.message); }
    };
    if (service) {
      const timer = setTimeout(finish, 300);
      timer.unref?.();
      service.stop(() => {
        clearTimeout(timer);
        console.log('[Network] mDNS service unpublished');
        finish();
      });
    } else {
      finish();
    }
  } catch (err) {
    console.error('[Network] Failed to stop mDNS:', err.message);
  }
}

// ── Exports ─────────────────────────────────────────────────────────────────────
module.exports = {
  getLocalIP,
  getNetworkInterfaces,
  selectNetworkInterface,
  followNetwork,
  getLocalName,
  generateQRCode,
  generatePairingToken,
  startMDNS,
  stopMDNS,
};
