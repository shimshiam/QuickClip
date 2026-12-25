# QuickClip

<div align="center">
  <img src="./assets/appIcon.png" alt="QuickClip icon" width="112">

  **Private, local-network clipboard and file sharing between Windows and iPhone.**

  [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
  ![Platform: Windows and iOS](https://img.shields.io/badge/Platform-Windows%20%7C%20iOS-4F46E5.svg)
  ![Built with Electron, Node.js, and WebSockets](https://img.shields.io/badge/Built%20with-Electron%20%7C%20Node.js%20%7C%20WebSockets-06B6D4.svg)
</div>

<p align="center">
  <img src="./assets/readme/quickclip-demo.gif" alt="QuickClip product demo showing pairing, clipboard sync, file transfer, and trusted devices between Windows and iPhone" width="860">
</p>
<p align="center"><sub><a href="./assets/readme/quickclip-demo.mp4">Watch the full 1080p demo with sound</a></sub></p>

QuickClip runs an HTTPS and WebSocket server inside an Electron app on your Windows PC. An iPhone on the same local network connects through the QuickClip web app, allowing text, images, and files to move in either direction without a cloud relay.

> [!IMPORTANT]
> Transfers stay on the local network, but every device on that network should still be treated as untrusted. Keep pairing invitations and device credentials private, and only install the QuickClip certificate you generated on your own PC.

## Windows executable

Download `QuickClip-Setup.exe` from the
[latest release](https://github.com/shimshiam/QuickClip/releases/latest), or build it with
`npm ci` followed by `npm run dist:win`, which creates `dist/QuickClip-Setup.exe`.
The installer is not code-signed, so Windows may show a SmartScreen warning; choose
**More info > Run anyway** to continue. Run it once to install QuickClip for your
Windows account; setup launches QuickClip automatically when finished, and you can
reopen it anytime from the desktop shortcut, Start menu, or Windows system tray.
Electron is bundled, so Node.js is not required on that PC. Installation extracts
the runtime once; normal launches run the installed executable directly.
Settings, paired devices, certificates, and shared files remain in the Windows
user profile, outside the executable.

For a folder build, use `npm run pack:win` and launch
`dist/win-unpacked/QuickClip.exe`. Keep the entire `win-unpacked` folder together.

`npm run dist:portable` optionally builds the single-file `dist/QuickClip.exe`.
That launcher extracts the runtime on every launch and starts more slowly than
the installed or folder version. Prefer the installer for everyday use.

## What it does

- Synchronizes copied text and clipboard images between Windows and iPhone.
- Skips anything a password manager marks as private on the Windows clipboard (`ExcludeClipboardContentFromMonitorProcessing`, `CanIncludeInClipboardHistory` = 0, `CanUploadToCloudClipboard` = 0), failing closed on malformed privacy buffers so copied passwords never reach the phone or history.
- Transfers photos, videos, documents, and archives up to 500 MB over local Wi-Fi, with drag-and-drop file sharing on Windows.
- Keeps a searchable, filterable (`All` / `Text` / `Images`) session-only clipboard history and a persistent shared-file list.
- Encrypts traffic in transit with a locally generated, name-constrained CA and server certificate.
- Pairs each phone using a single-use QR invitation with a live five-minute countdown, then issues a separate revocable device credential.
- Offers optional password-protected joining with a password you choose on Windows and a device-review flow whenever trusted devices exist.
- Provides per-device labeled **Access**, **View**, and **Write** controls from the **Trusted Devices** drawer and **Settings > Trusted Devices**, with individual device removal and a disconnect-all action.
- Confirms clipboard delivery and supports retries when a receipt does not arrive.
- Lets you copy, search, filter, or clear clipboard history; search and filter saved files by type, source, age/expiration, or size; sort files by date, name, or size; open saved files, reveal them in Explorer, and delete individual or batched managed copies with reclaimed-space confirmation.
- Provides clipboard and file-sharing expiry, a live shared-storage quota meter (covering received files, partial uploads, and clipboard history images), upload limits, and blocking for executable, script, OneNote, Office query, and macro-enabled file types.
- Runs in the Windows system tray (with per-executable tray icon isolation so installed and dev builds never collide), with in-app and tray pause/resume, separate text, image, and file sync settings, and a remote-access master switch.
- Selects a local network adapter automatically or lets you choose one from **Settings > Network Interface** or the system tray menu.
- Features a **Modern Brushed** desktop and mobile interface with **Light Aluminum** and **Dark Titanium** themes, a persistent desktop sidebar rail, and a floating tab bar on iPhone.

## Demo

### Pair from Windows

<p align="center">
  <img src="./assets/readme/windows-pairing-current.png" alt="QuickClip Pair tab in Light Aluminum mode showing the brushed sidebar rail, active QR code with countdown, optional joining password, server URL pill, and first-time iPhone certificate setup steps" width="760">
</p>
<p align="center"><sub>The Pair tab keeps the QR code, live 5-minute countdown, joining password controls, and three-step iPhone certificate checklist together alongside the brushed sidebar rail (showing live storage quota and password-manager protection). Pairing screenshots use an isolated test server; the pictured QR is no longer valid. Clipboard, Files, Devices, and Settings screenshots also use the isolated test browser and sample content. Certificate setup images and recordings remain physical-device references.</sub></p>

Scan the QR code after installing and trusting the certificate. With **Require joining password** off, the phone joins directly. To protect joining, turn it on, enter your own password, and select **Save** before scanning the new QR. The phone displays a password field and **Join QuickClip** button before receiving its device credential.

<p align="center">
  <img src="./assets/readme/phone-joining-password.png" alt="QuickClip phone password dialog with a visible password field and Join QuickClip button" width="330">
</p>
<p align="center"><sub>Phone layout captured in an isolated Chromium test window. Tap the field to open the keyboard. Incorrect passwords show an error without joining.</sub></p>

The phone stores its device credential locally and removes the invitation from the visible URL. A pending invitation survives a page refresh in the same tab. Opening a new QR link in an existing tab restarts pairing.

Scanning a new code in a browser that is already paired replaces that browser's entry on Windows instead of adding a duplicate; the new entry keeps the old entry's Access, View, and Write permissions. Each entry is named after the device and browser, for example **iPhone · Safari**, **iPhone · Chrome**, or **iPhone · Home Screen app**, and shows when it was paired. Safari, Chrome, and a Home Screen app each keep their own credential, so each one appears as a separate entry.

### Clipboard in both directions

<table>
  <tr>
    <td width="50%">
      <video src="./assets/readme/windows-to-iphone-clipboard.mp4" controls playsinline width="100%"></video>
      <p><sub>Windows to iPhone: copying the selected Notepad text adds it to QuickClip's clipboard history so it is available on the connected phone.</sub></p>
      <p><a href="./assets/readme/windows-to-iphone-clipboard.mp4">Open the Windows-to-iPhone recording</a></p>
    </td>
    <td width="50%">
      <video src="./assets/readme/iphone-to-windows-clipboard.mov" controls playsinline width="100%"></video>
      <p><sub>iPhone to Windows: QuickClip reads the clipboard after the user approves the paste action, sends it to Windows, and waits for delivery confirmation.</sub></p>
      <p><a href="./assets/readme/iphone-to-windows-clipboard.mov">Open the iPhone-to-Windows recording</a></p>
    </td>
  </tr>
</table>

> [!NOTE]
> GitHub may show the recordings as links instead of inline players. The linked files are the same demos stored in this repository.

<p align="center">
  <img src="./assets/readme/phone-clipboard-current.png" alt="QuickClip phone Clipboard tab showing Connected status, Send Clipboard to PC button, sample clipboard text, and floating bottom pill navigation" width="360">
</p>
<p align="center"><sub>Current phone layout captured in Chromium with sample text. Tap Send Clipboard to PC to push content to Windows, or Copy to copy a received item.</sub></p>

<p align="center">
  <img src="./assets/readme/windows-clipboard-history.png" alt="Windows Clipboard History tab with search filter, All/Text/Images segmented filter, sample project notes, and brushed sidebar rail" width="760">
</p>
<p align="center"><sub>Windows Clipboard History with instant search, All / Text / Images filtering, source tags, and one-click Copy. History is session-only and expires automatically.</sub></p>

Browser clipboard access requires a user action on iOS, so the phone cannot silently monitor or replace the system clipboard in the background. Tap **Send Clipboard to PC** or **Copy** when moving content through the phone.

### Transfer files

<p align="center">
  <img src="./assets/readme/phone-files-current.png" alt="QuickClip phone Files tab with Send File to Windows button and a shared sample text file" width="360">
</p>
<p align="center"><sub>Current phone Files layout captured in Chromium. Send File to Windows opens the device file picker; Save downloads a shared file. On iPhone, the picker offers Photos, the camera, Files, and other providers.</sub></p>

Files uploaded from the phone are stored under QuickClip's per-user `runtime/received` directory. Files dropped onto the Windows dropzone or selected via **Share File with Mobile** are copied into the same managed directory and announced to connected phones, where **Save** requests a short-lived download link.

<p align="center">
  <img src="./assets/readme/windows-files-current.png" alt="Windows Files tab with drag-and-drop dropzone, live storage quota pill, search and type/source/age/size filters, multi-select batch bar, sorting, Share File with Mobile, Open, Folder, and Delete saved copy controls" width="760">
</p>
<p align="center"><sub>Drag and drop files directly onto the dropzone or click Share File with Mobile. Search and filter saved copies by type, source (Phone or Windows), age/expiration, or size; select multiple files (including Shift-click ranges) or use the one-click Expired chip to batch-delete saved copies and reclaim quota without touching original source files.</sub></p>

### Manage devices

Click the connection badge in the top-right header to open the **Trusted Devices** slide-over drawer. Each paired device shows its name (device and browser), connection state, pairing date, and labeled **Access**, **View**, and **Write** toggle pills. The same permissions are also available as switches under **Settings > Trusted Devices**.

<p align="center">
  <img src="./assets/readme/windows-device-permissions.png" alt="Trusted Devices slide-over drawer showing iPhone · Safari, connected, pairing timestamp, labeled Access, View, and Write pills, Remove, Pair New, and Disconnect All" width="760">
</p>
<p align="center"><sub>Allow a device to view shared content, send content to Windows, or do both. Turn off Access to block it while keeping its pairing, or choose Remove to require pairing again.</sub></p>

### Configure synchronization

<p align="center">
  <img src="./assets/readme/windows-settings-current.png" alt="QuickClip Preferences and Security screen showing sync switches, remote access master switch, history and expiry limit cards, Network Interface selector, and Trusted Devices" width="760">
</p>
<p align="center"><sub>Preferences &amp; Security controls text, image, and file sync; the remote-access master switch; history limits, content expiry, and shared storage capacity; network interface selection; and trusted device permissions.</sub></p>

<details>
<summary><strong>Light Aluminum and Dark Titanium pairing views</strong></summary>

<table>
  <tr>
    <td width="50%"><img src="./assets/readme/windows-pairing-current.png" alt="QuickClip Pair tab in Light Aluminum mode with brushed sidebar rail and optional joining password"></td>
    <td width="50%"><img src="./assets/readme/windows-pairing-dark-current.png" alt="QuickClip Pair tab in Dark Titanium mode with brushed sidebar rail and optional joining password"></td>
  </tr>
  <tr>
    <td><sub>Light Aluminum pairs brushed chrome trim and sidebar rail with a clean matte workspace.</sub></td>
    <td><sub>Dark Titanium presents the same brushed trim, sidebar rail, QR code, and certificate workflow in dark mode.</sub></td>
  </tr>
</table>

</details>

## Architecture & How It Works

```mermaid
flowchart LR
    subgraph Windows[Windows PC - Electron main process]
        Desktop[Desktop renderer]
        IPC[Preload and IPC boundary]
        Monitor[Clipboard monitor]
        Policy[Settings and pause policy]
        Files[File manager]
        Runtime[(Per-user runtime storage)]
        Server[HTTPS and WebSocket server<br/>port 8443]
        TLS[Local CA and server certificate]
        MDNS[Bonjour / mDNS advertisement]
    end

    subgraph Phone[iPhone - browser or installed web app]
        PWA[QuickClip PWA]
        PhoneClipboard[Clipboard permission prompt]
        PhoneFiles[Photos, camera, and Files picker]
    end

    Desktop <--> IPC
    IPC <--> Monitor
    IPC <--> Files
    IPC <--> Policy
    Monitor <--> Server
    Files <--> Server
    Policy --> Server
    Monitor --> Runtime
    Files --> Runtime
    TLS --> Server
    Server --> MDNS

    PWA <-->|WSS events, transfer receipts, and settings| Server
    PWA <-->|HTTPS history, uploads, and downloads| Server
    Desktop -. QR pairing link .-> PWA
    PhoneClipboard <--> PWA
    PhoneFiles <--> PWA
```

1. **Startup:** Electron migrates legacy data when needed, loads trusted-device credential hashes and settings, chooses a local IPv4 address, creates or reuses TLS certificates, registers a per-executable Windows tray icon, and starts Express and WebSocket on port `8443`, listening only on the selected adapter's address. The service enforces strict `Host` validation, per-IP rate limits on pairing, certificate downloads, and WebSocket upgrades, and advertises over Bonjour/mDNS on that adapter only.
2. **Pairing:** The desktop QR code contains the PC's `.local` name (or its IP address, see [Network interface selection](#network-interface-selection)) and a single-use invitation in the URL fragment. The phone exchanges it at `/api/pair` for a device credential, removes the fragment and uses the credential for authenticated API calls and the WebSocket handshake, where it travels in the `Sec-WebSocket-Protocol` header rather than the URL. Password-protected invitations require the saved joining password before issuing a credential. Windows stores only device credential hashes (compared in constant time) and a salted scrypt hash of the joining password; the password is never embedded in the QR code.
3. **Windows to iPhone clipboard:** The Windows clipboard monitor polls for changes, skips clipboard items marked private by password managers (failing closed on malformed privacy buffers), records accepted text or images in session history, and broadcasts a WebSocket event. Disabled image sync skips image reads. Eligible images are checked using pixel fingerprints, with PNG encoding only when pixels or dimensions change; oversized dimensions are rejected first. Text travels in the event; image history sends metadata and a thumbnail, while full-resolution image data is fetched only when the phone copies it.
4. **iPhone to Windows clipboard:** A tap on **Send Clipboard to PC** lets the browser read text or an image. The PWA sends a transfer ID and payload over WebSocket. Windows validates the active settings and size limits, writes the system clipboard, records the item, and returns a receipt. Unconfirmed clipboard transfers can be retried for five minutes without intentionally duplicating a receipt already accepted in the current Windows session.
5. **Files:** Phone uploads use authenticated HTTPS and stream into managed temporary storage before being moved into `runtime/received`. Files dropped onto Windows or chosen via **Share File with Mobile** are copied into that directory. Connected devices receive a WebSocket availability event; downloads use file-scoped tickets that expire after 60 seconds.
6. **Settings and pause:** Desktop settings update the shared policy and are broadcast to connected phones. Disabling a content type or pausing sync (from either the desktop header **Sync Active** toggle or the system tray menu) blocks new transfers without deleting existing history or files.

QuickClip uses TLS between the phone and PC and does not require a cloud service. It is not an internet-facing service and should remain behind a trusted local network and firewall.

## Requirements

- Windows 10 or Windows 11, 64-bit
- Node.js 22.12 or newer, only to run or build from source
- Git, if cloning instead of downloading the repository as an archive
- A Windows PC and iPhone on the same Wi-Fi network
- A network that allows devices to communicate with each other; guest networks and AP/client isolation usually block QuickClip

## Run from source

```powershell
git clone https://github.com/shimshiam/QuickClip.git
cd QuickClip
npm install
npm start
```

For development, use `npm run dev`. This opens Electron's developer tools with the desktop app.

On first launch QuickClip:

1. Creates `%APPDATA%/quickclip/runtime` and validated settings.
2. Generates a local CA and a server certificate for the PC's `.local` name and current IP address under `runtime/certs`.
3. Starts the HTTPS and WebSocket server on port `8443`, on the selected network adapter only.
4. Starts clipboard monitoring and advertises the local HTTPS service with Bonjour/mDNS on that adapter.
5. Opens the desktop dashboard, where **Create Code** (or clicking the QR frame) generates a single-use QR invitation.

## One-time iPhone setup

### 1. Move the CA certificate to the iPhone

On the Windows **Pair** tab, select **Download CA Certificate**. Transfer `QuickClip-CA.crt` to your iPhone, then open it from the Files app.

<p align="center">
  <img src="./assets/readme/iphone-ca-file.jpg" alt="QuickClip CA certificate saved in the iPhone Files app" width="520">
</p>
<p align="center"><sub>The QuickClip CA file is ready to be opened on the iPhone so iOS can download its configuration profile.</sub></p>

### 2. Install the configuration profile

Open **Settings > General > VPN & Device Management**, select **QuickClip**, and install the profile.

<p align="center">
  <img src="./assets/readme/iphone-profile.png" alt="iPhone VPN and Device Management screen showing the QuickClip configuration profile" width="430">
</p>
<p align="center"><sub>After the certificate file is opened, the QuickClip entry appears under Configuration Profile in VPN & Device Management.</sub></p>

### 3. Enable full trust

Open **Settings > General > About > Certificate Trust Settings**. Under **Enable Full Trust for Root Certificates**, turn on **QuickClip** and confirm.

<p align="center">
  <img src="./assets/readme/iphone-certificate-trust.png" alt="iPhone Certificate Trust Settings with full trust enabled for QuickClip" width="430">
</p>
<p align="center"><sub>Full trust allows iOS to validate QuickClip's local HTTPS page and secure WebSocket connection.</sub></p>

> [!NOTE]
> The QuickClip CA carries X.509 name constraints: it can only vouch for `localhost`, this PC's own `<PC name>.local` name, and private-network IPv4 addresses (10/8, 172.16/12, 192.168/16, 100.64/10, 169.254/16, 127/8). Even with full trust enabled, it cannot be used to impersonate public websites. Versions up to 1.1.0 created a CA without the PC's name; QuickClip replaces it automatically on first start.

> [!IMPORTANT]
> After updating from 1.1.0 or earlier, or after renaming the PC, phones cannot connect until you set them up again. On each phone, remove the old QuickClip profile, repeat the steps above with the new certificate, and scan a new pairing code. If QuickClip is on the Home Screen, delete it and add it again from the new page.

### 4. Scan and connect

Return to the Windows **Pair** tab. Leave **Require joining password** off for QR-only joining, or turn it on, enter a password, and select **Save**. Select **Create Code** if no code is displayed, then scan it with the iPhone camera within five minutes. If prompted, enter the password you saved on Windows and tap **Join QuickClip**. Wait for **Connected**. In Safari, use **Share > Add to Home Screen** if you want QuickClip to launch like an app.

> [!TIP]
> If **Connecting...** persistently remains on screen in Safari after the certificate is installed and trusted, open the pairing link in **Chrome on the iPhone** instead.

<details>
<summary><strong>Why Windows may call the CA certificate untrusted</strong></summary>

<p align="center">
  <img src="./assets/readme/windows-certificate.png" alt="Windows certificate viewer stating that the QuickClip CA is not trusted by the Windows root store" width="330">
</p>
<p align="center"><sub>Double-clicking the downloaded CA on Windows can show this message because the CA is not installed in the Windows Trusted Root store. QuickClip's iPhone setup only requires transferring this file and trusting it on iOS; this Windows dialog is not the iPhone trust step.</sub></p>

</details>

## Configuration and storage

QuickClip stores runtime data in `app.getPath('userData')/runtime`, normally `%APPDATA%/quickclip/runtime` on Windows.

| Path | Purpose |
| --- | --- |
| `runtime/config.json` | Validated synchronization and security settings; legacy tokens are ignored |
| `runtime/devices.json` | Trusted device names, IDs, permissions, and credential hashes |
| `runtime/certs/` | Local CA, server certificate, private keys, and the last certificate IP |
| `runtime/received/` | Files transferred in either direction |
| `runtime/received/index.json` | Metadata and managed local paths for shared files |
| `runtime/clipboard-images/` | Full-resolution images for the current clipboard-history session |
| `runtime/tmp/` | Temporary storage used while phone uploads are in progress |

When migrating from the older project-level `data/` directory, QuickClip copies and verifies the data before activating the new location. The original directory is retained as a recovery copy. Clipboard history is session-only; associated image files are removed as entries expire, history is cleared, or the app exits. Received files persist.

At startup, QuickClip renews the server certificate if it expires within 30 days, has already expired, or the selected IP has changed (clamping server certificate lifetime so it never outlives the CA). Certificate and key files are written atomically (`0600` temp file + rename). Startup keeps the existing CA certificate and key so routine renewal does not require reinstalling the iPhone profile, checks the certificate signature, PC name, IP address, and matching private key, and refuses invalid or incomplete CA material instead of silently replacing the trusted CA. The one exception is a CA without the name constraints described above, one that does not permit this PC's current name, or one whose constraints cannot be verified (such as a non-RSA key): QuickClip replaces it once and shows a reinstall notice until you dismiss it. Leftover folders from an interrupted data migration, which could hold a copy of the CA key, are deleted at startup, and a legacy `data/certs` folder beside the app is removed once migration has completed. Certificate storage permissions are restricted before keys are read or generated. The certificate is also renewed when the address changes while QuickClip is running. Expiry checks run at startup; they do not restore trust if iOS has disabled the installed profile.

The desktop window runs with context isolation, a sandboxed renderer, no Node.js access, and strict `senderFrame === mainFrame` IPC validation. It cannot open new windows, navigate away from the bundled interface, embed webviews, or use device permissions other than clipboard writes and fullscreen.

### Pairing, privacy and storage controls

In the Windows **Pair** tab, select **Create Code** (or **New pairing code** in **Settings > Trusted Devices**), then scan it within five minutes. Each code works once; generating another invalidates the previous code. Up to 20 devices can be trusted. A device credential that goes unused for 90 days expires, and that device must pair again; any connection or request from the phone keeps it active. **Remove** revokes one device's credential. **Disconnect all** removes all trusted devices and invalidates the current invitation. These actions close connections and invalidate the affected download links and active requests.

**Joining password:** choose 1–128 characters, including letters, spaces, and symbols. The preference and password hash persist across restarts. Leave the password field blank to keep the saved password, or enter a replacement and select **Save**. Saving a new password or changing the requirement invalidates the previous QR and creates a fresh one. Five incorrect attempts invalidate an invitation; create another code to try again.

**Changing a password with paired devices:** selecting **Save** opens a device review modal before anything changes whenever any trusted device is paired (connected or offline).

<p align="center">
  <img src="./assets/readme/windows-password-device-review.png" alt="Change password dialog with Keep all, Remove all, individual device Keep/Remove toggles, and labeled Access, View, and Write toggle pills" width="760">
</p>
<p align="center"><sub>Isolated test capture: keep the connected iPhone with Write off and remove the offline iPad. Choices take effect only after Save changes. The background QR is no longer valid.</sub></p>

- Choose **Keep all** or **Remove all**, or toggle **Keep / Remove** for individual devices.
- Adjust **Access**, **View**, and **Write** using the same labeled toggle pills as the **Trusted Devices** drawer. Permissions are disabled for devices marked for removal, and View/Write controls are disabled when Access is off.
- Select **Save changes** to apply the password and device choices. Removed devices must pair again; kept devices retain their credentials with the selected permissions. **Cancel** leaves everything unchanged.

If the device list or permissions change during review, cancel and reopen it. Without any paired devices, changing the password applies immediately.

Each paired device has three permissions, saved across app restarts:

| Permission | When enabled | When disabled |
| --- | --- | --- |
| **Access** | Allows the device to connect, subject to its View and Write permissions | Blocks remote reads and writes without removing the pairing; View and Write choices are preserved |
| **View** | Allows clipboard history, shared-file lists, downloads, and live content updates | Blocks those reads and updates; Write can remain enabled |
| **Write** | Allows clipboard submissions and file uploads to Windows, subject to sync settings | Blocks submissions and uploads; View can remain enabled |

View and Write changes take effect on the existing connection. Turning off View clears the phone's displayed history, cancels reads, and invalidates download links while leaving permitted uploads running. Turning off Write cancels uploads and pending clipboard images while leaving permitted downloads running. Access off disconnects the device and cancels all its requests; the phone retries while waiting for Access to be enabled. Turning off a permission cannot recall content already copied or downloaded.

**Allow remote access** blocks all remote reads, writes and pairing when switched off, while retaining trusted devices for later use. The phone retries after it is enabled. **Pause sync** (in the desktop header or system tray) only stops new transfers; it leaves existing shared content accessible and displays a banner with a one-click **Resume** button.

Clipboard history expires after **15 minutes** by default, including while sync is paused. File shares expire after **24 hours** by default; saved Windows copies and original source files remain intact. Settings allows 1–1440 minutes for clipboard history and 1–720 hours for file shares. File age is measured from when it was shared; changing the file lifetime recalculates availability for retained files. Previously downloaded or copied content cannot be recalled from another device.

Shared files, partial uploads, and active clipboard history images (`runtime/clipboard-images/`) share a **2048 MB** default quota, configurable from 500 to 102400 MB and displayed live in the sidebar rail and Files dropzone. QuickClip reserves capacity for pending writes, limits uploads to two at once, and keeps at least 256 MB of disk space free. Expired shares still occupy disk space. Filter by **Expired shares** (or click the **Expired** quick-cleanup chip), **From Phone / Windows**, type, age, or size in **Files** and batch-delete saved copies to reclaim space; original source files are unaffected.

Executables, scripts (including `.mjs`, `.cjs`, `.pyz`, `.pyzw`), shortcuts, disk images, archives with active handlers (`.cab`, `.wim`), OneNote files (`.one`, `.onepkg`), Office query/link files (`.iqy`, `.slk`, `.dqy`, `.oqy`, `.rqy`), and macro-enabled Office files are blocked when shared and when opened through QuickClip, including older saved files. Filenames are re-validated after sanitization, capped to 120 characters while preserving extensions, and strictly confined to `runtime/received/`. This extension-based safeguard is not malware scanning and does not inspect archive contents. Files received from a phone are tagged with Windows Mark-of-the-Web (Internet zone), so SmartScreen, Office Protected View and macro blocking apply however they are opened. **Open** launches only images, PDFs, text, audio, video and Office Open XML documents; other types are shown in Explorer instead.

### Limits and delivery behavior

- Text clipboard payload: up to 1 MiB of UTF-8 data.
- Clipboard image: PNG or JPEG, up to 20 MiB compressed and after PNG conversion, and up to 40 megapixels.
- File upload: one file per request, up to 500 MiB, with at most two simultaneous uploads.
- Clipboard history: 1 to 200 items, with 50 as the default.
- Clipboard delivery confirmation: 15-second confirmation window and a five-minute retry window.
- Download tickets: scoped to one file or image, valid for 60 seconds, and capped at 100 active tickets per device (with up to 8 concurrent WebSockets per device and 64 total server connections).

The text and image limits can be lowered with `maxTextBytes` and `maxImageBytes` in `runtime/config.json` while QuickClip is closed. Large images can be sent as ordinary files. If a phone upload is interrupted by backgrounding or stalls for 60 seconds without progress, check Windows before retrying because file uploads do not use clipboard-style receipt deduplication.

### Network interface selection

QuickClip prefers private LAN addresses on likely Ethernet or Wi-Fi adapters over known virtual adapters, VPNs, shared VPN address ranges, and link-local addresses. This is a heuristic; adapter names cannot prove which network your iPhone can reach.

To override it, choose an adapter from **Settings > Network Interface** or right-click the QuickClip tray icon and open **Network Interface**. Pick the adapter and address on the iPhone's network, or choose **Automatic** to clear the override. Finish transfers first: changing this setting saves the choice and restarts QuickClip, clearing session clipboard history. Phones paired by name reconnect if they can reach the new adapter; otherwise scan a new QR code after the restart. The existing CA is retained.

The saved choice follows that adapter's current address, including DHCP changes. If the adapter is unavailable, QuickClip falls back to automatic selection and marks the saved choice as unavailable in the interface selector and tray menu.

While running, QuickClip checks its address every five seconds and after the PC wakes. It moves once two checks agree, so a change usually takes 5–10 seconds:

- **New address:** the server, certificate, mDNS advertisement, footer, and any pairing code on screen move to it without a restart. Active transfers are interrupted and must be retried. The CA is retained.
- **Network lost:** QuickClip shows `127.0.0.1` and waits. It does not move to a VPN or virtual adapter unless you selected one.
- **Same address returns:** phones reconnect by themselves; no new code or certificate is needed.
- **Started offline:** QuickClip begins serving once a network appears.

QuickClip keeps its current address when another equally suitable adapter appears.

Pairing codes use the PC's name, such as `https://my-pc.local:8443`, so a paired phone finds the PC again after its address changes. Windows answers `.local` lookups itself over mDNS. If a phone cannot open the code, because the network blocks mDNS or the phone does not support it, turn on **Pair by IP address** on the **Pair** tab and scan the new code. A phone paired that way must pair again when the address changes. QuickClip uses the IP address by itself when you select a VPN or virtual adapter, which do not carry `.local` lookups, or when the PC name contains characters that are not allowed in a network name, such as an underscore.

## Troubleshooting

<details>
<summary><strong>The iPhone stays on "Connecting..."</strong></summary>

- Confirm that the Windows PC and iPhone are on the same Wi-Fi network.
- Avoid guest Wi-Fi, AP isolation, or client isolation.
- Confirm that the QuickClip profile is both installed and enabled under **Certificate Trust Settings**.
- Allow Electron/QuickClip on Windows **Private networks**. QuickClip uses TCP port `8443`; Bonjour/mDNS uses UDP port `5353`.
- If the page never opens, turn on **Pair by IP address** on the **Pair** tab and scan the new code. The network may block `.local` names.
- If the phone was paired by IP address, scan a new QR code after the PC's address changes.
- After updating from 1.1.0 or earlier, install the new certificate on the phone.
- If Safari continues to show **Connecting...**, use **Chrome on the iPhone** to open the pairing link.

</details>

<details>
<summary><strong>The browser reports a private or untrusted connection</strong></summary>

Installing the profile and enabling full trust are separate iOS steps. Verify both **Settings > General > VPN & Device Management > QuickClip** and **Settings > General > About > Certificate Trust Settings > QuickClip**.

</details>

<details>
<summary><strong>The PC's local IP address changed</strong></summary>

QuickClip follows the change by itself within about 10 seconds and shows a tray message with the new address. No restart or CA reinstall is needed.

A phone paired with the PC's name (`https://<PC name>.local:8443`) reconnects by itself.

A phone paired by IP address is tied to the old address, so scan a new QR code, and add a Home Screen app again if you use one. The phone cannot prove its old pairing from the new address, so it appears as a new entry in Trusted Devices. Remove the old entry yourself; the list holds 20 devices, and entries unused for 90 days expire. Reserving a fixed address for the PC in your router avoids this.

</details>

<details>
<summary><strong>A transfer is disabled or remains unconfirmed</strong></summary>

Check the Windows Settings tab, the header **Sync Active / Paused** control, and the tray's pause state. Clipboard sends wait for a receipt from Windows; reconnect and use **Retry** within five minutes if delivery was not confirmed. For an interrupted file upload, check the Windows Files tab before sending it again.

</details>

### Transfer recovery

Interrupted or malformed uploads are rejected and temporary files are cleaned up; startup also removes generated upload files left by a crash. If the file index cannot be saved, unpublished managed copies are removed. If deletion fails, the file stays listed so it can be retried. Interrupted uploads must be restarted.

The phone clears remote history after disconnects or denied reads. Delayed responses cannot restore content after permission loss or overwrite a newer refresh.

### Password prompt troubleshooting

If the keyboard appears without a visible password field on an older build, update QuickClip and reload the phone page. The current interface shows the connection overlay until joining succeeds and opens the keyboard only when the field is tapped. Scan a fresh QR if the invitation expired, was replaced, or reached its retry limit. An already trusted device reconnecting without a new invitation does not need to enter the joining password again.

## Verification

```powershell
npm test
npm run test:electron
npx electron test/file-preview-smoke.cjs
```

`npm test` runs 122 unit and integration tests (three certificate-chain checks require `openssl` on `PATH` and skip otherwise) covering transport, rate limits, Host/URL validation, settings persistence, password verification and retry limits, device-review validation and failed-save rollback, certificate validation, permission changes, upload cleanup and stall/quota handling, file safety, batch deletion and file filters, mDNS resilience, address changes and offline recovery, migration, per-executable tray identity, overlapping clipboard polls and writes, and history storage. `npm run test:electron` runs an isolated Electron check for clipboard decoding, the desktop and phone interfaces, multi-file drops and phone downloads, confirmed clipboard transfers, pause/resume, history reload, custom-password joining, existing-tab QR navigation, a visible, clickable password field, device-review cancellation, selection, and labeled permission pills, and batch file filtering and deletion. `npx electron test/file-preview-smoke.cjs` checks text and image previews, phone sizing, error feedback, and cleanup. These are Chromium checks, not a substitute for testing on a physical iPhone. Test screenshots are written to `.test-output/`.

For final device verification, send text and an image in both directions, copy a history image after reloading the phone page, upload and download a file, and reconnect after locking the phone.

## Releasing

```powershell
npm version minor -m "chore(release): v%s"
git push --follow-tags
```

Use `patch` instead of `minor` for fixes only. The first command updates the version, commits it, and creates the tag. Pushing the tag starts the [release workflow](.github/workflows/release.yml), which runs `npm test`, builds the installer, and publishes it as a GitHub release. If a step fails, nothing is published.

## License

Distributed under the MIT License, as declared in `package.json`.
