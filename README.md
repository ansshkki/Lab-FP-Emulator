# Lab attendance: phone punches for ZKTeco attendance software

One server with two parts:

1. **Phone app (PWA):** Employees tap **Punch**, then **Check in** or **Check out**. It only works
   on the lab Wi-Fi, and only on the one phone the admin registered for them.
2. **Device emulator:** It **pretends to be a ZKTeco attendance terminal** on port 4370 (UDP and TCP). Your
   existing "Attendance Management" program adds it like any other device and downloads the phone punches from it.

```
Phones ──HTTPS──► this server (saves punches) ◄── port 4370 ── Attendance Management
                                                              (thinks it is a device)
```

## Status

- **Emulator:** Tested with **pyzk**, an independent open-source ZK client that works with real terminals. It
  connects over TCP and UDP, passes the comm key check, reads the device info, and downloads users and punches
  in all three record formats.
- **Phone app and admin page:** Registration, punching, cheating attempts, network limits and admin protection
  are tested end to end with a software phone key (`test/web.test.js`). Run `npm test`.
- **Not yet tested with your attendance program, or on real phones.** Those are the next steps (below).

## Requirements

- Windows PC on the office network (it can be the PC that runs the attendance program).
- [Node.js](https://nodejs.org) **22.13 or newer**.
- For phones: a domain name and an HTTPS certificate (see [Phone app setup](#phone-app-setup)).

## Set up

1. Copy this folder to the PC and run `npm install` in it once.
2. Edit `config.json` if needed (see [Settings](#settings)). The defaults match your current terminal.
3. Allow port 4370 through Windows Firewall. In PowerShell **as administrator**:

   ```powershell
   New-NetFirewallRule -DisplayName "ZK bridge UDP 4370" -Direction Inbound -Protocol UDP -LocalPort 4370 -Action Allow
   ```

   ```powershell
   New-NetFirewallRule -DisplayName "ZK bridge TCP 4370" -Direction Inbound -Protocol TCP -LocalPort 4370 -Action Allow
   ```

4. Start it from this folder:

   ```powershell
   npm start
   ```

   It prints the PC's IP addresses. Use the one on the office network (for example `192.168.1.x`).

## Test with the attendance program

1. **Back up the attendance database first** (the program has *Backup Database*). Test punches you download
   become real records in it.
2. Add a test punch for one employee at an easy-to-spot time, using a real enrollment number:

   ```powershell
   npm run punch -- add 101 --time "2026-12-17 03:33:00"
   ```

3. In the attendance program, add a device:
   - IP address: the server PC's IP. Use its own IP even if the program runs on the same PC.
   - Port: `4370`
   - Comm key: the same as `device.commKey` in `config.json` (`0` by default)
   - Machine number: `2`, so punches from phones show `SENSORID = 2` and can be told apart from the fingerprint terminal (`1`)
4. Connect, then choose **Download attendance logs**. The 03:33 punch should appear for that employee.
5. Whatever happens, keep the server window open and note what the program said. The full exchange is in
   `logs/protocol-<date>.log`. Anything the emulator did not recognise is marked `!!` on the console
   and has a `"flag"` in the log file. That file is what I need if it doesn't work.
6. Delete the test punch in the program afterwards if you don't want to keep it.

If the program does not connect, try the other profiles (`"profile": "bw"` or `"legacy"`), and send me the log.

## Adding punches by hand

```powershell
npm run punch -- add 101                                  # now, check-in
npm run punch -- add 101 --out --time "2026-12-17 16:05:00"
npm run punch -- sample 101 102                           # today 08:00 in, 16:00 out
npm run punch -- list
npm run punch -- restore                                  # un-hide punches the program "cleared"
```

States: `0` in, `1` out, `2` break out, `3` break in, `4` overtime in, `5` overtime out (`--state N`).

## Quick setup (one step)

**From the internet** (once the project is on GitHub), in PowerShell on the server PC:

```powershell
irm https://raw.githubusercontent.com/ansshkki/Lab-FP-Emulator/main/install.ps1 | iex
```

It downloads the newest version into `C:\LabAttendance` and starts the setup. Run the same line again to update:
`data/`, `certs/`, `logs/` and `config.json` are never overwritten.

**From a copy of this folder:** double-click **`Setup.cmd`** (or `powershell -ExecutionPolicy Bypass -File .\setup.ps1`).

The setup asks for administrator rights, then:

1. installs Node.js if needed,
2. finds the PC's lab address and network,
3. gets an https certificate (see below),
4. writes `config.json`,
5. asks for the admin password the first time,
6. asks for the attendance database (Enter = `\\server\Share\ATTBACKUP.MDB`, or `-Mdb "path"`): employees are imported
   from it, and the **سجل دوامي** screen re-reads it every 10 minutes (Windows task "Lab Attendance Sync"),
7. opens the firewall (TCP 443 or 8443, TCP+UDP 4370),
8. runs the server in the background as a Windows task that starts with the PC and restarts it if it stops,

then prints the admin and app addresses and opens the admin page. `setup.ps1 -Remove` stops the server and
removes the task and firewall rules (data is kept).

### Certificate: your own domain (recommended) or the IP address

The first run asks for a domain name.

**With a domain** (e.g. `attendance.yourlab.com`): a free **Let's Encrypt** certificate, trusted by every phone,
so phones install nothing. The setup asks you to accept Let's Encrypt's terms. The server stays private: the
domain is checked through a DNS record, never by visiting the server.

- **Domain at Cloudflare (fully automatic):** create an API token at Cloudflare → My Profile → API Tokens →
  *Edit zone DNS* template, for your domain's zone, and paste it when asked (or `-CloudflareToken`). The server
  then points the domain at this PC, updates it if the PC's IP changes, and renews the certificate by itself.
  The token is stored in `config.json`.
- **Any other DNS provider:** the setup shows two records to add by hand (an `A` record to the PC's IP, and a
  temporary `TXT` record) and waits. Run the setup again every ~2 months to renew; the server log warns 30 days
  before expiry.
- Some routers refuse public names that point to local addresses ("DNS rebinding protection"). The setup checks
  this and warns; allow the domain in the router, or add a local DNS entry for it.

**Without a domain** (leave it empty, or `-NoDomain`): a lab certificate for `https://<PC address>`, made by the
setup's own small certificate authority in `certs/`. Each phone installs it once: open
`https://<PC address>/ca/lab-ca.crt` and install it as a **CA certificate** (Android: Settings → Security →
Encryption & credentials → Install a certificate → CA certificate. iPhone: install the profile, then Settings →
General → About → Certificate Trust Settings → turn it on). Without it the app still works after tapping through
the browser warning, but can't be installed as an app. Run the setup again if the PC's IP changes; phones keep
trusting the same authority.

**Keep `certs/` private**, and give the attendance PC a fixed IP address in the router.

## Phone app setup (manual alternative)

### 1. A name and a certificate (once)

The app keeps its phone key with browser security features that only work on a **secure (https) address**. Use a
real name with a trusted certificate, for example `https://attendance.your-lab-domain.com`, so phones show no
warnings and can install the app. A plain `http://192.168.5.10` will not work.

1. **Name:** Point a name at the server PC's lab IP address. Either:
   - add a DNS record at your domain provider (`A attendance → 192.168.5.10`), or
   - add a local DNS entry in the lab router, if it supports that. Some routers block public names that point to
     private addresses ("DNS rebinding protection"); the local entry avoids that.
2. **Certificate:** Get a free Let's Encrypt certificate with **DNS validation**, which works even though the server
   is never reachable from the internet. On Windows, [win-acme](https://www.win-acme.com) does this and renews it
   automatically. Save it as PEM files, e.g. `certs/fullchain.pem` and `certs/privkey.pem`. Restart the server
   after each renewal (every ~60–90 days) to load the new certificate.
3. In `config.json`:

   ```json
   "web": {
     "port": 443,
     "origin": "https://attendance.your-lab-domain.com",
     "tls": { "cert": "certs/fullchain.pem", "key": "certs/privkey.pem" },
     "allowedNetworks": ["192.168.5.0/24"],
     "labName": "Your lab name"
   }
   ```

   `allowedNetworks` is the **lab Wi-Fi's** address range: only phones on it can register or punch. If the admin
   PC is on a different network, add it to `adminNetworks`.
4. Open the port in the firewall (as administrator):

   ```powershell
   New-NetFirewallRule -DisplayName "Lab attendance HTTPS" -Direction Inbound -Protocol TCP -LocalPort 443 -Action Allow
   ```

5. Set the admin password:

   ```powershell
   npm run admin-password
   ```

You can try the whole thing on the server PC itself without steps 1–4: open `http://localhost:8080/app/` there
(localhost is treated as secure).

### 2. Employees (admin page)

Open `https://<your name>/admin/` on a lab computer.

- **Add employees:** paste one per line: `101, Name`. Use the **same enrollment numbers** as in the attendance
  program, or the punches won't match anyone.
- **Register a phone:** click **رمز تسجيل** (registration code) next to the employee. A 6-digit code appears (valid 15 minutes,
  once). With the employee in front of you:
  1. They open `https://<your name>/app/` on their phone, on the lab Wi-Fi.
  2. **iPhone:** Share → *Add to Home Screen*, then open the app from the Home Screen. (Recommended: the
     Home Screen app has its own storage. **المتابعة من المتصفح** (continue in the browser) also works, but Safari may erase the registration
     after 7 days of use without opening the app, and installing later needs a new code.) **Android:** tap **تثبيت التطبيق** or use the browser menu.
  3. They enter the code and tap **تسجيل الهاتف**.
- **New phone:** create a new code. Registering it switches off the old phone automatically.
- **Lost or left phone:** click **إلغاء الهاتف** (remove phone).

### 3. Daily use

Open the app → **تسجيل الدوام** → **دخول** (in) or **خروج** (out), or **إلغاء** (cancel) → green check. Nothing is recorded before
that choice. The same choice again within 5 minutes does not create a second punch. The punch is saved with the **server's** clock and is waiting for the attendance program as a punch from
device number 2.

**سجل دوامي** (in the app; the admin has a **سجل الدوام** button for every employee) shows, month by month,
every punch, absence, lateness, early leave, leave day, missing punch and manual entry. It comes from the attendance
program's database, with that program's own shifts and grace minutes, plus app punches it has not downloaded yet.

- It is as fresh as the database file: if `ATTBACKUP.MDB` is a backup made once a day, the history is up to a day old.
  Days without newer data are never shown as absent.
- Employees see only their own history: the request is signed by their registered phone.
- If the file stops being readable, the admin page says so; details are in `logs/sync.log`.

### How cheating is prevented

| Attempt | What stops it |
|---|---|
| Logging in as a colleague on my own phone | There are no passwords. An account only works on the phone the admin registered, which holds a key that can't be copied out of it. |
| Copying the app or its data to another phone | That key never leaves the phone. Without it, the server refuses the punch. |
| Punching from home or outside | Only accepted from the lab Wi-Fi addresses (`allowedNetworks`). |
| Re-sending an old punch | Each punch uses a one-time challenge from the server. |
| Changing the punch time | The time comes from the server, not the phone. |
| Carrying a colleague's phone, or using it while it's unlocked | **Not prevented.** There is no fingerprint/face step, so whoever holds a registered phone can punch for its owner. Refused attempts are written to the server window and log. |

## Settings

`config.json`:

| Setting | Default | Meaning |
|---|---|---|
| `device.profile` | `tft` | Which kind of terminal to imitate: `tft` (color screen, 40-byte records; matches yours), `bw` (black-and-white, 16-byte), `legacy` (8-byte) |
| `device.commKey` | `0` | Comm key (communication password). Must match the device entry in the attendance program |
| `device.serialNumber`, `deviceName` | | What the program sees as serial number and name |
| `device.machineNumber` | `2` | Device number reported to the program |
| `device.overrides` | `{}` | Change any profile value, e.g. `{"firmware": "Ver 6.60 ...", "options": {"~Platform": "..."}, "attlogFormat": 16}` |
| `listen.port`, `udp`, `tcp` | `4370`, both | Where to listen |
| `users.serve` | `false` | Whether *Download user info* receives the employee list. Off = empty list, so nothing in the program can change |
| `punches.verifyMode` | `1` | Verify code for hand-added punches (`1` fingerprint, `0` password, `15` face) |
| `protocol.unknownCommands` | `ack` | Answer to commands it doesn't know: `ack` (OK) or `unknown` |
| `protocol.unknownOptions` | `empty` | Answer to device options it doesn't know: `empty` (`name=`) or `error` |
| `log.console` | `info` | `quiet`, `info` (one line per command), `debug` (every packet with hex) |
| `database` | `data/attendance.db` | SQLite file with employees, phones and punches |
| `attendanceDb.path` | set by the setup | The attendance program's .mdb, read (never changed) for the history screen |
| `attendanceDb.correctionLeaveTypes` | `["OK"]` | Leave types that mean "approved by the admin" (a full working day), not a day off |
| `web.enabled` | `true` | Run the phone app and admin page |
| `web.port` | `8080` | Web port (`443` in production) |
| `web.origin` | `http://localhost:8080` | The exact address phones open. The phone's key is stored per address: **changing it later means registering all phones again** |
| `web.tls` | `null` | `{ "cert": "...pem", "key": "...pem" }` or `{ "pfx": "...pfx", "passphrase": "..." }` (what setup.ps1 writes) for HTTPS |
| `web.allowedNetworks` | localhost only | Address ranges (CIDR) allowed to register and punch: the lab Wi-Fi |
| `web.adminNetworks` | `null` | Ranges allowed to open the admin page (`null` = same as `allowedNetworks`) |
| `web.minPunchIntervalMinutes` | `5` | The same choice (check in, or check out) again within this time is ignored |
| `web.labName` | `مخبر الخطيب` | Shown in the app |

## How it behaves

- **Clearing:** If the program clears the device's logs, punches are only hidden from the device view.
  They are never deleted from the server's database.
- **Writes are ignored:** Uploading users, fingerprints, time or settings to the emulator is accepted and
  logged, but nothing changes. The server stays the source of truth.
- **Fingerprints and faces:** None are ever stored or sent.

## Files

| Path | What |
|---|---|
| `src/zk/packet.js` | Packet format, checksum, TCP framing |
| `src/zk/commkey.js` | Comm key check |
| `src/zk/time.js` | ZK date/time encoding |
| `src/zk/records.js` | Punch, user and free-space record layouts |
| `src/zk/profiles.js` | Device profiles |
| `src/zk/device.js` | Answers to each command |
| `src/zk/server.js` | UDP and TCP listeners |
| `src/store.js` | SQLite storage |
| `src/history.js` | Attendance history: shifts, absence, lateness, early leave, leave, manual entries |
| `src/log.js` | Protocol log |
| `src/web/server.js` | Phone app and admin API: registration, punch checks, static files |
| `src/web/net.js` | Lab network check |
| `src/web/admin-auth.js` | Admin password and login sessions |
| `public/app/` | Phone app (PWA) |
| `public/admin/` | Admin page |
| `public/shared/` | Lab identity (colors, logo, Cairo font) and the attendance history screen, used by both |
| `scripts/punch.js` | Hand-entry tool |
| `scripts/admin-password.js` | Sets the admin password |
| `install.ps1` | Downloads the project from GitHub and runs the setup |
| `setup.ps1`, `Setup.cmd` | One-step setup of the server PC |
| `src/web/acme.js` | Let's Encrypt client (DNS validation, Cloudflare, automatic renewal) |
| `scripts/import-mdb.ps1` | Imports employees from the attendance program's .mdb |
| `scripts/sync-mdb.js`, `export-mdb.ps1`, `sync-hidden.vbs` | Copy the attendance history from the .mdb into `data/history.json` |
| `scripts/setup-config.js`, `setup-domain.js`, `import-employees.js` | Helpers used by the setup and import scripts |
| `test/` | Unit tests, web tests with a software phone key, and pyzk end-to-end tests (`$env:PYZK_PYTHON` = a python.exe with `pyzk` installed; skipped otherwise) |
