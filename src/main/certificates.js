'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const proc = require('process');
const { X509Certificate, createPrivateKey } = crypto;
const { protectCertificateDirectory } = require('./certificate-permissions');
const RENEW_BEFORE_MS = 30 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function writeAtomic(filePath, content, options = {}) {
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { encoding: 'utf-8', ...options });
    if (options.mode && proc.platform !== 'win32') {
      try { fs.chmodSync(tmp, options.mode); } catch (_) { /* best effort */ }
    }
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_) { /* ignore cleanup error */ }
    throw err;
  }
}

function serverDomains(localIP, localName) {
  return [...new Set([localIP, '127.0.0.1', 'localhost', localName])].filter(Boolean);
}

function serverValidityDays(caCertPem, maxDays = 365) {
  const caExpires = Date.parse(new X509Certificate(caCertPem).validTo);
  const remaining = Math.floor((caExpires - Date.now()) / DAY_MS);
  return Math.max(1, Math.min(maxDays, Number.isFinite(remaining) ? remaining : maxDays));
}

function needsRenewal(cert, key, ca, localIP, localName) {
  try {
    const parsed = new X509Certificate(cert);
    const expires = Date.parse(parsed.validTo);
    const starts = Date.parse(parsed.validFrom);
    const now = Date.now();
    return !Number.isFinite(expires) || !Number.isFinite(starts)
      || starts > now || expires <= now + RENEW_BEFORE_MS
      || !parsed.checkPrivateKey(createPrivateKey(key)) || !parsed.verify(ca.publicKey)
      || parsed.checkIP(localIP) !== localIP || (!!localName && !parsed.checkHost(localName));
  } catch (_) {
    return true;
  }
}

/**
 * QuickClip – Local CA + Server Certificate Generation
 *
 * Creates a name-constrained local Certificate Authority (see cert-authority.js)
 * and per-IP server certificates.  Certs are persisted to `<dataDir>/certs/` and
 * renewed when the LAN IP changes, or at startup when expiry is within 30 days.
 */

// ── generateCertificates ────────────────────────────────────────────────────────
/**
 * @param {string} dataDir  – Absolute path to the application data directory
 * @param {string} localIP  – Current LAN IPv4 address (e.g. "192.168.1.42")
 * @param {string} [localName] – This PC's .local name; a CA that does not permit it is replaced
 * @returns {Promise<{ ca: string, cert: string, key: string, caPath: string, rotated: boolean }>}
 */
async function generateCertificates(dataDir, localIP, localName = '') {
  const { createCA, createCert, hasNameConstraints, isPermittedAddress } = require('./cert-authority');
  if (!isPermittedAddress(localIP)) {
    console.warn(`[Certs] ${localIP} is not a private-network address; phones will reject its certificate. Select a LAN adapter from the tray menu.`);
  }

  const certsDir = path.join(dataDir, 'certs');
  const caPath   = path.join(certsDir, 'ca.crt');
  const caKeyPath = path.join(certsDir, 'ca.key');
  const certPath = path.join(certsDir, 'server.crt');
  const keyPath  = path.join(certsDir, 'server.key');
  const ipPath   = path.join(certsDir, 'ip.txt');
  // Survives crashes and failed starts so the "reinstall on iPhone" notice is never lost.
  const rotationPath = path.join(certsDir, 'rotation-pending');

  try {
    // Fail closed before reading existing keys or creating any key material.
    protectCertificateDirectory(certsDir);
    if (fs.existsSync(caPath) !== fs.existsSync(caKeyPath)) {
      throw new Error('The local CA is incomplete. Restore its matching certificate and key from a backup.');
    }
    // An unconstrained root trusted on a phone can vouch for any website, so a
    // CA created before name constraints existed is replaced (once) by a new one.
    // So is one that does not permit this PC's name (older versions, or a renamed PC).
    const outdated = (pem) => {
      try { return !hasNameConstraints(pem, localName); } catch (_) {
        // A certificate Node can read but whose name constraints cannot be confirmed
        // (e.g. a non-RSA key) is replaced, not trusted. Unreadable files fail below.
        try { new X509Certificate(pem); return true; } catch (__) { return false; }
      }
    };
    if (fs.existsSync(caPath) && fs.existsSync(caKeyPath) && outdated(fs.readFileSync(caPath, 'utf-8'))) {
      console.log('[Certs] Replacing the CA with one restricted to this PC and private networks…');
      fs.writeFileSync(rotationPath, new Date().toISOString(), 'utf-8');
      for (const file of [caKeyPath, caPath, certPath, keyPath, ipPath]) fs.rmSync(file, { force: true });
    }
    // ── First-run: no CA exists yet ───────────────────────────────────────────
    if (!fs.existsSync(caPath) || !fs.existsSync(caKeyPath)) {
      console.log('[Certs] First run – generating CA and server certificate…');

      fs.mkdirSync(certsDir, { recursive: true });

      // 1. Create CA (restricted to private-network names)
      const ca = await createCA({ validity: 3650, localName }); // ~10 years

      // 2. Create server cert signed by the CA
      const serverCert = await createCert({
        ca: { key: ca.key, cert: ca.cert },
        domains: serverDomains(localIP, localName),
        validity: serverValidityDays(ca.cert),
      });

      // 3. Persist everything atomically
      writeAtomic(caKeyPath, ca.key, { mode: 0o600 });
      writeAtomic(caPath, ca.cert);
      writeAtomic(keyPath, serverCert.key, { mode: 0o600 });
      writeAtomic(certPath, serverCert.cert);
      writeAtomic(ipPath, localIP);

      console.log('[Certs] CA and server certificate generated for', localIP);

      return {
        ca: ca.cert,
        cert: serverCert.cert,
        key: serverCert.key,
        caPath,
        rotated: fs.existsSync(rotationPath),
      };
    }

    // ── Subsequent runs ───────────────────────────────────────────────────────
    const caCert  = fs.readFileSync(caPath, 'utf-8');
    const caKey   = fs.readFileSync(caKeyPath, 'utf-8');
    const ca = new X509Certificate(caCert);
    if (!ca.ca || !ca.checkPrivateKey(createPrivateKey(caKey)) || !ca.verify(ca.publicKey)
      || Date.parse(ca.validFrom) > Date.now() || Date.parse(ca.validTo) <= Date.now()) {
      throw new Error('The local CA is invalid, expired, or does not match its key. Restore a valid matching CA or replace it and pair your devices again.');
    }
    let   cert    = fs.existsSync(certPath) ? fs.readFileSync(certPath, 'utf-8') : '';
    let   key     = fs.existsSync(keyPath) ? fs.readFileSync(keyPath, 'utf-8') : '';
    const lastIP  = fs.existsSync(ipPath) ? fs.readFileSync(ipPath, 'utf-8').trim() : '';

    // Keep the trusted CA; replace only the server certificate and its key.
    if (lastIP !== localIP || !key || needsRenewal(cert, key, ca, localIP, localName)) {
      console.log(`[Certs] Renewing server certificate for ${localIP} (address changed, certificate due, or files missing/invalid)…`);

      const serverCert = await createCert({
        ca: { key: caKey, cert: caCert },
        domains: serverDomains(localIP, localName),
        validity: serverValidityDays(caCert),
      });

      cert = serverCert.cert;
      key  = serverCert.key;

      writeAtomic(keyPath, key, { mode: 0o600 });
      writeAtomic(certPath, cert);
      writeAtomic(ipPath, localIP);

      console.log('[Certs] Server certificate regenerated for', localIP);
    } else {
      console.log('[Certs] Loaded existing certificates for', localIP);
    }

    return { ca: caCert, cert, key, caPath, rotated: fs.existsSync(rotationPath) };
  } catch (err) {
    console.error('[Certs] Certificate generation failed:', err);
    throw err; // Propagate — the server cannot start without certs
  }
}

// ── Exports ─────────────────────────────────────────────────────────────────────
/** Call once the user has seen the CA-replacement notice. */
function acknowledgeRotation(dataDir) {
  fs.rmSync(path.join(dataDir, 'certs', 'rotation-pending'), { force: true });
}

module.exports = {
  generateCertificates,
  acknowledgeRotation,
};
