# QuickClip — Technical Edge Cases & Resilience Guide

This document is a historical review. The implementation now uses confirmed clipboard transfers, bounded payloads, current-content hash tracking instead of a one-second echo guard, disk-backed clipboard images, disk-streamed uploads, and per-user runtime storage. See README.md for current behavior and verification. The observations below describe the earlier implementation and remaining platform considerations.

Each section details potential failure modes and actionable mitigation strategies based on the current codebase.

## Verified security and resilience behavior

- Electron follows the current supported major (45.x). Its clipboard API has been asynchronous since Electron 44, so polls, phone writes and history copies run one at a time through a queue (`src/main/serial-queue.js`): polls never overlap or pile up, a poll never sees a half-finished phone write, and write permission is checked again when a queued write reaches the clipboard. Transfers from all connections share a second queue, so a retry waits for the first write and finds its receipt; one connection can have at most four transfers waiting. Electron resolves writes even when Windows refused them, so every write is read back. While another app has the clipboard open, Electron lists its formats without the password-manager markers and reports no error; the only sign is a slow answer, so a poll that takes 15 ms or more to list formats sends nothing and tries again on the next tick. The Electron smoke test checks the real clipboard API and startup seeding without writing to the clipboard, then runs isolated transfer tests.

- Certificate storage is restricted before keys are read or generated. Certificate and key writes use atomic `0o600` temporary files and rename, and server certificate lifetimes are clamped so they never exceed the CA's expiry. Startup preserves healthy server certificates, repairs mismatched server keys, and rejects incomplete, mismatched, expired, or not-yet-valid CA material without silently replacing the trusted CA. A CA that does not permit this PC's `.local` name (versions up to 1.1.0, or a renamed PC) is replaced once, with a reinstall notice.
- Windows tray registration (`src/main/tray.js`) derives a deterministic RFC 4122 v5 GUID per normalized `execPath` (omitted on single-file portable runs) so dev/unpacked builds and installed builds never collide in Windows' `TrayNotify\IconStreams` cache. Closing the desktop window hides to tray only when a live tray icon exists (`hasTray()`).
- The local HTTPS and WebSocket server (`src/main/server.js`) disables `X-Powered-By`, validates `Host` against the bound LAN IP, this PC's `.local` name, and `127.0.0.1`, rate-limits `/api/pair`, `/ca.crt`, and WebSocket upgrades per IP, validates upgrade URLs inside `verifyClient` and a `try/catch` guard (preventing unauthenticated `ERR_INVALID_URL` crashes), caps total connections (`64`), per-device sockets (`8`), and download tickets (`100`), verifies credential digests in constant time (`crypto.timingSafeEqual`), and enforces `senderFrame === mainFrame` on all Electron IPC handlers.
- mDNS startup and teardown (`src/main/network.js`) pass an explicit error callback to `Bonjour`, attach an `'error'` listener to the underlying UDP/mDNS socket, and wait for service unpublish confirmation (with a 300 ms fallback) before destroying the Bonjour instance.
- File safety and clipboard privacy (`src/main/file-safety.js`, `src/main/file-manager.js`, `src/main/clipboard-monitor.js`, `src/main/storage.js`): path separators inside filenames are rejected, filenames are re-validated after sanitization and capped to 120 characters preserving extensions, blocked extensions include OneNote, Office query files, `.cab`/`.wim`, and `.mjs`/`.cjs`/`.pyz`, `isSafePath()` and `openFile()` are strictly confined inside `runtime/received/`, `runtime/clipboard-images/` counts toward the shared storage quota and 256 MB free-disk floor, Windows clipboard privacy opt-out buffers shorter than 4 bytes fail closed as private, and failed atomic JSON writes clean up leftover `.tmp` files.
- Changing the joining password opens the device-review modal whenever any trusted device exists (connected or offline) and rolls back atomically if saving fails.
- Per-device View and Write changes apply on the existing connection. Removing View cancels reads and download tickets; removing Write cancels uploads and pending clipboard images. Unrelated transfers continue. Removing Access closes the connection and cancels all requests for that device.
- The phone clears displayed remote content on disconnection or denied history responses. Late responses cannot restore content after access is lost or overwrite a newer authorized refresh. Connection failures point to network, firewall, address, and certificate checks rather than assuming every failure is a certificate problem.
- Uploads stream to disk, drop stalled transfers after 60 seconds without progress instead of enforcing a fixed total duration, and track upload quota reservations without rescanning saved files on every chunk. Interrupted and malformed requests release their temporary files; startup removes generated temporary files left by a crash. Failed file-index writes remove unpublished copies, and failed file deletions remain listed for retry.
- Multer, Electron, and `node-forge` use patched releases, `mkcert` has been replaced by the local name-constrained CA generator in `src/main/cert-authority.js`, and the unused `clipboard-event` native dependency has been removed. Production dependencies have zero `npm audit --omit=dev` vulnerabilities (remaining `npm audit` findings are moderate `minimatch` advisories inside the dev-only `electron-builder` packaging toolchain). Certificate/key validation uses Node's native `crypto`, and HTTPS uses Node's TLS implementation.

Remaining platform limitations: a phone paired by IP address must pair again after the PC's IP changes, and networks that block mDNS need that kind of pairing; router isolation and iOS certificate trust require device/network configuration; interrupted uploads restart from the beginning. Resumable uploads are not implemented. The historical mitigation proposals below should not be read as claims that those features exist.

---

## 1. Network Discovery & Interface Management (`network.js`)

### 1.1. Virtual Network Adapter Trapping
* **Status: Fixed.** Automatic selection ranks likely LAN interfaces ahead of known virtual/VPN adapters and link-local addresses, with deterministic tie-breaking. Both **Settings > Network Interface** and the tray's **Network Interface** submenu provide a persisted manual override and an **Automatic** option. Changing the choice restarts QuickClip so certificates, accepted hosts, and pairing details agree. An unavailable preferred adapter falls back to automatic selection. See README.md for usage and limitations. The description below records the original failure.
* **Location:** [`src/main/network.js:L16-L31`](file:///d:/VSCode/QuickClip/src/main/network.js#L16-L31) (`getLocalIP`)
* **The Edge Case:**
  Currently, `getLocalIP()` iterates through `os.networkInterfaces()` and returns the **first** non-internal IPv4 address it encounters (`if (!iface.internal && iface.family === 'IPv4') return iface.address;`).
  If a Windows machine has virtualized adapters active—such as Hyper-V (`vEthernet`), WSL2 (`172.x`), Docker (`172.17.x`), VMware (`192.168.163.x`), or VPN/ZeroTier/Tailscale (`100.64.x`) interfaces—Node.js may enumerate the virtual interface before the physical LAN/Wi-Fi adapter (`192.168.x.x`).
* **Impact:**
  The generated QR code encodes an unreachable IP address (`https://172.17.0.1:8443`). When the iPhone scans the QR code over local Wi-Fi, connection timeouts occur immediately.
* **Mitigation:**
  * Score and prioritize network interfaces: rank standard private subnet ranges (`192.168.0.0/16` and `10.0.0.0/8` on standard Ethernet/Wi-Fi adapters) above known virtual adapter names (`*vEthernet*`, `*WSL*`, `*VMware*`, `*Docker*`).
  * Add an explicit **Network Interface Selector** in the system tray menu (`tray.js`) allowing users to override the detected interface.

---

### 1.2. IP Address Shifts During Sleep/Resume (DHCP Lease Renewal)
* **Status: Fixed for phones paired by name.** `checkNetwork()` in `src/main/main.js` compares the address every five seconds and on `powerMonitor` `resume`. When two checks agree, it renews the server certificate (same CA), moves the running HTTPS/WebSocket server with `rebind()`, restarts mDNS, and refreshes the footer and any QR code on screen. Losing the network falls back to `127.0.0.1`; the same address returning reuses the certificate and pairing code. Pairing codes use the PC's `<PC name>.local` name, so the phone page keeps its origin, credential, and Home Screen app, and reconnects at the new address. The CA permits only that one extra name, which needed a new CA and one certificate reinstall per phone. A phone paired by IP address (**Pair by IP address**, or a VPN adapter) still needs a new QR scan and leaves its old entry in Trusted Devices. The description below records the original failure.
* **Location:** [`src/main/certificates.js:L78`](file:///d:/VSCode/QuickClip/src/main/certificates.js#L78) & [`src/main/main.js:L257`](file:///d:/VSCode/QuickClip/src/main/main.js#L257)
* **The Edge Case:**
  QuickClip checks `getLocalIP()` once on application startup. If the Windows PC enters sleep mode and wakes up connected to a different Wi-Fi access point or receives a new IP via DHCP (e.g., shifting from `192.168.1.42` to `192.168.1.55`), the Express (`server.js`), WebSocket (`wss`), and `mkcert` certificate (`server.crt`) remain bound to the outdated IP address.
* **Impact:**
  The iPhone PWA drops its connection and cannot reconnect using its cached IP or the stale QR code on screen.
* **Mitigation:**
  * Hook into Electron's `powerMonitor` module (`powerMonitor.on('resume')`) and OS network state events (`net.isOnline()`).
  * When a LAN IP change is detected live, trigger `generateCertificates()` for the new IP, restart the HTTPS/WS server on the new IP, re-broadcast via mDNS, and update the QR code inside `mainWindow`.

---

### 1.3. Router AP Isolation & Subnet Boundaries
* **Location:** `startMDNS(port)` in [`src/main/network.js`](file:///d:/VSCode/QuickClip/src/main/network.js)
* **The Edge Case:**
  Many corporate networks, public/school Wi-Fi networks, and home guest networks enable **AP Isolation (Client Isolation)**, which blocks direct peer-to-peer TCP (`port 8443`) and UDP broadcast (`port 5353`) communication between connected devices. Furthermore, if the Windows PC is connected via wired Ethernet (`192.168.1.10`) and the iPhone via 5GHz Wi-Fi (`192.168.2.15`), multicast DNS (mDNS) traffic often does not traverse VLAN/subnet boundaries without a multicast reflector.
* **Impact:**
  Pairing fails with a generic connection timeout or mDNS discovery failure.
* **Mitigation:**
  * Detect connection failures on the PWA (`app.js`) and surface diagnostic guidance to the user on mobile (e.g., *"Ensure AP Isolation is disabled on your router and both devices share the exact same subnet"*).

---

## 2. Clipboard Synchronization & Echo Guarding (`clipboard-monitor.js`)

### 2.1. Echo-Guard Window Race Conditions
* **Location:** [`src/main/clipboard-monitor.js:L9`](file:///d:/VSCode/QuickClip/src/main/clipboard-monitor.js#L9) (`ECHO_GUARD_MS = 1000`)
* **The Edge Case:**
  When QuickClip writes remote clipboard data from the iPhone (`writeToClipboard`), it suppresses clipboard monitoring for `1000 ms` to prevent infinite WebSocket loopbacks:
  ```javascript
  echoGuardUntil = Date.now() + ECHO_GUARD_MS;
  ```
  However, this introduces two race conditions:
  1. **Rapid Local Copy:** If the user rapidly copies text on their PC within `1000 ms` after a sync event, the local copy is silently discarded (`Date.now() < echoGuardUntil`).
  2. **Delayed Clipboard Manager Re-writes:** Third-party clipboard utilities (like Windows Cloud Clipboard `Win + V`, *Ditto*, or *1Password*) frequently re-inject or sanitize clipboard contents `1.2 to 2.0 seconds` after an external write. This falls outside the `1000 ms` guard and bounces the text back to the iPhone.
* **Mitigation:**
  * Replace fixed time-based guards (`ECHO_GUARD_MS`) with a **content-hash ring buffer**. Before broadcasting a local clipboard change over WebSockets, check if `md5(newContent)` matches any item received from the remote client within the last `10 seconds`.

---

### 2.2. Large Image Memory Spikes & Payload Stalls
* **Status: Fixed for bounded image processing and transfer.** Disabled image sync skips clipboard image reads. Polling and startup check dimensions before accessing pixels, and only changed, eligible images are encoded as PNG. Pixel fingerprints use native bitmap memory without copying it. Existing disk-backed images, metadata notifications, and authenticated image downloads keep full images out of WebSocket messages. Polling still reads and hashes eligible images every 500 ms; it is not event-driven. The description below records the original failure.
* **Location:** [`src/main/clipboard-monitor.js:L35-L52`](file:///d:/VSCode/QuickClip/src/main/clipboard-monitor.js#L35-L52) & `broadcastClipboard` in [`src/main/server.js:L155`](file:///d:/VSCode/QuickClip/src/main/server.js#L155)
* **The Edge Case:**
  If a Windows user takes a full-screen multi-monitor screenshot or copies an uncompressed 4K/8K bitmap image (`40+ MB raw memory`), `clipboard-monitor.js` converts the entire image into a base64 PNG payload.
* **Impact:**
  Broadcasting a massive base64 JSON payload over WebSocket (`ws://`) every `500 ms` can block the Node.js event loop on the Windows PC and cause memory crashes in mobile Safari on iOS due to aggressive per-tab RAM quotas.
* **Mitigation:**
  * Enforce maximum resolution/compression bounds when broadcasting images over WebSockets, or send only a lightweight metadata/thumbnail alert via WS and allow the PWA client to pull the full-res image via an authenticated HTTPS `GET /api/clipboard/latest-image` endpoint.

---

### 2.3. Complex & Binary Clipboard Formats (`CF_HDROP`)
* **Location:** `pollTimer` loop in [`src/main/clipboard-monitor.js`](file:///d:/VSCode/QuickClip/src/main/clipboard-monitor.js)
* **The Edge Case:**
  When users copy files in Windows Explorer (`Ctrl+C`), the clipboard is populated with `CF_HDROP` file paths rather than plain text (`clipboard.readText()`) or images (`clipboard.readImage()`). Similarly, copying formatted tables from Microsoft Excel includes rich HTML, RTF, and CSV payloads simultaneously.
* **Mitigation:**
  * Ensure the polling loop explicitly verifies clipboard format tokens (`clipboard.availableFormats()`) and gracefully ignores unsupported binary formats without generating empty history items or throwing unhandled errors.

---

## 3. High-Speed File Transfers & Disk Operations (`server.js` & `file-manager.js`)

### 3.1. iOS Safari Background Suspension During Large Uploads
* **Location:** [`src/main/server.js:L134-L140`](file:///d:/VSCode/QuickClip/src/main/server.js#L134-L140) (`multer.memoryStorage()`)
* **The Edge Case:**
  When transferring a large file (`500 MB` video from iPhone Camera Roll), if the user switches apps or locks their screen on iOS midway through the upload, Safari immediately suspends background network activity and drops the WebSocket/HTTPS stream.
* **Impact:**
  Because `multer.memoryStorage()` buffers the entire file in RAM before passing it to `fileManager.saveFile()`, dropped connections cause the entire buffer to be lost, requiring the user to restart the upload from 0%. Additionally, buffering `500 MB` directly in RAM can trigger Node.js out-of-memory crashes on low-spec PCs.
* **Mitigation:**
  * Switch `multer` from `memoryStorage()` to `diskStorage()` so chunks are streamed directly to disk (`data/received/.tmp/`) with minimal RAM overhead.
  * Implement resumable HTTP range uploads (`Tus.io` pattern or custom offset tracking) so interrupted transfers can resume exactly where Safari dropped them.

---

### 3.2. Filename Collisions & Path Traversal
* **Location:** [`src/main/file-manager.js`](file:///d:/VSCode/QuickClip/src/main/file-manager.js)
* **The Edge Case:**
  If an uploaded file contains relative path characters (`../../Windows/System32/cmd.exe`) or if multiple files share identical generic names (`IMG_0001.JPG`), standard file writes can either overwrite existing data (`index.json` or previous transfers) or attempt path traversal outside the `data/received/` sandbox.
* **Mitigation:**
  * Sanitize all incoming filenames using `path.basename(req.file.originalname)`.
  * Append unique cryptographic hashes or UUID prefixes to stored files on disk (`UUID-IMG_0001.JPG`) while preserving original display names inside `index.json`.

---

## 4. Certificate Authority & Trust Management (`certificates.js`)

### 4.1. iOS Certificate Trust Revocation & Expiration
* **Status: Server certificate renewal fixed.** Startup renews certificates at or within 30 days of expiration, including already expired certificates, even if the IP is unchanged. Missing or unreadable certificate contents and missing server keys are also regenerated using the existing CA. Healthy certificates are reused. iOS resetting certificate trust remains a manual device setting; renewal does not restore revoked trust. The description below records the original failure.
* **Location:** [`src/main/certificates.js:L43`](file:///d:/VSCode/QuickClip/src/main/certificates.js#L43) (`validity: 3650`) & `serverCert` (`validity: 365`)
* **The Edge Case:**
  While the generated root CA (`ca.crt`) is valid for ~10 years, the per-IP server certificate (`server.crt`) is valid for `365 days`. When the server certificate expires—or if an iOS major version update resets user profiles under **Settings → General → About → Certificate Trust Settings**—Safari will block `wss://` WebSocket connections and show a *“This Connection is Not Private”* warning.
* **Mitigation:**
  * Check `serverCert` validity dates on startup in `certificates.js`. If within 30 days of expiration, auto-regenerate `server.crt` using the existing root `ca.key`.
  * If the PWA client detects SSL/WebSocket handshakes failing, display a banner prompting the user to re-verify Certificate Trust Settings in iOS.
