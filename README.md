# Nepali Calendar (BS/AD)

An offline-first Nepali calendar for BS 2000–2199 (AD 1943–2143), with BS↔AD conversion, holidays, tithi/panchanga sync, tasks, recurring events, birthdays, budgets, reports, reminders, JSON/Excel backup, a PWA, Cordova Android, and a Tauri desktop wrapper.

The canonical calendar table is embedded in `index.html`. The old unused `bs_cal_data.js` table was removed because it conflicted with that table. `index.html` is the source for the web app and all generated native/desktop copies.

## Run the web app

Open `index.html` directly, or serve this directory over HTTP. The PWA/service worker is optional; bundled Cordova and Tauri apps do not register it.

To synchronize generated copies after editing a root web asset:

```sh
node scripts/sync-web.js
node scripts/sync-web.js --check
```

The script updates `app-android/www/`, `app-desktop/ui/`, and `final Nepali Calendar (BS_AD).html`. CI runs the check through the package tests.

## Backup server

Start the authenticated local server with Python 3:

```sh
python3 server.py 8777
```

It listens on loopback by default and prints a random bearer token. Enter that token in **Backup → Backup server token**; do not put it in the server URL. To use a stable token, set `NP_CAL_SERVER_TOKEN`. Backups are stored in `backups/` (override with `NP_CAL_BACKUP_DIR`) with owner-only file permissions and a 60-backup retention limit.

For a browser on another device, explicitly opt in to LAN access and allow the exact app origin:

```sh
python3 server.py 8777 --lan --allow-origin https://your-app.example
```

For an app opened directly as `file://`, explicitly opt in to its serialized null origin:

```sh
python3 server.py 8777 --allow-origin null
```

The null origin is never enabled implicitly, and the bearer token is still required. Alternatively, open the app at `http://localhost:8777`, which is allowed automatically.

CORS is never wildcard. Static serving is limited to public app assets; `server.py`, `.git`, backups, dotfiles, and arbitrary repository files are not served. API requests require the bearer token.

### Backup and privacy behavior

- JSON and Excel exports contain entries, calendar metadata, panchanga, settings, budgets, occurrence state, and reminder state. Excel includes a chunked `BackupState` sheet for complete round trips.
- Full server/automatic backups refuse to run while privacy-hidden data is locked. JSON/Excel partial exports omit hidden income/expense/notes and private state instead of silently creating a plaintext backup of them.
- Full restore requires the privacy lock to be unlocked. Locked merge imports omit private items and state while allowing non-private entries/settings. Device PIN, PIN throttle, server URL, and server token are not included in backups.
- The PIN uses PBKDF2-SHA-256 where Web Crypto is available, migrates legacy hashes after a successful unlock, and persists failed-attempt throttling. The PIN protects the UI; it does **not** encrypt the underlying stored data.
- Imported IDs are remapped in occurrence, snooze, fired-reminder, and notification-history references when necessary.

Browser notification permission is requested only when you tap **Enable**. If notifications are blocked or unsupported, the calendar banner stays hidden; **Settings → Notifications & reminders** shows the status, and in-app reminders continue to work.

## Android

Requirements: Node 20+, npm, JDK 17, and Android SDK 36.

```sh
cd app-android
npm ci
npm run sync:web
npm test
npx cordova prepare android
npx cordova build android
```

The pinned dependencies include Cordova 13, cordova-android 15.1, the file/device plugins, and `cordova-plugin-local-notifications-continued` 1.2.7. The generated manifest includes notification, boot, wake-lock, exact-alarm, and vibration permissions. Camera, microphone, location, and Wi-Fi hardware are not required; touchscreen is optional.

Reminders use a high-importance Android channel, `VISIBILITY_PUBLIC` through `androidLockscreen: true`, wake-up alarms, and idle delivery where supported. Android system notification settings and lock-screen visibility settings still apply. On Android 12+, open **Alarms & reminders** in notification settings if exact alarms are not already allowed; inexact delivery remains a fallback. `POST_NOTIFICATIONS` is requested at runtime on Android 13+.

Run the commands above locally for a development debug build. The **Android APK** workflow builds a release APK on `main` or manual dispatch, signs it with the repository keystore, verifies the signature, and uploads `nepali-calendar-signed-apk`; it no longer uploads a debug APK.

```sh
gh workflow run android.yml --ref main
```

Signing requires the repository secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD`. Both Android workflows pass an increasing CI `versionCode` to Cordova so repeated builds can update the same installation. The **Build & Sign** workflow produces both APK and AAB files and uploads them as `android-signed`:

```sh
gh workflow run build-and-sign.yml --ref main -f platform=android
```

To update an existing installation, the APK must be signed with the **same certificate** as the installed app. If it was installed from a debug build or a different key, back up its data and uninstall it before installing the release build, or sign with the original key; Android rejects a different signing certificate even when the version code is higher.

## Desktop

Requirements: Node 20+, a Rust toolchain, and the platform dependencies needed by Tauri.

```sh
cd app-desktop
npm ci
npm run build
```

On Windows, `_build_desktop.bat` performs the locked npm install and Tauri build. Windows login autostart is opt-in from **Settings → Display** and starts hidden in the system tray. The floating bar and main window use the Tauri capability configuration.

## Tests

From the repository root:

```sh
node --test tests/app.test.js tests/package.test.js
python3 -m unittest -v tests/server_test.py
```

Or run the app/package tests through Android:

```sh
cd app-android
npm test
```

The tests cover HTML escaping, deduplication signatures, all 73,051 embedded BS-date round trips, recurring/span summation, JSON and IndexedDB backup/restore, privacy filtering (including locked merge imports), PIN migration/throttling, ID remapping, ICS/print escaping, lock-screen notification options, service-worker API bypass (including repository subpaths), package synchronization, authentication, CORS, static-file denial, symlink denial, concurrent writes, and owner-only backup writes. The calendar test checks internal consistency only; official holiday/panchanga publication still needs the external verification noted below.

## CI and reproducibility

- `.nvmrc` pins Node 20; Android and desktop use exact npm versions and lockfiles.
- `android.yml` builds/tests a release APK, signs and verifies it with the repository keystore, runs server tests, and uploads only the signed APK artifact. Signed builds run on `main` or manual dispatch, not pull requests from untrusted forks.
- `desktop.yml` builds the Windows Tauri installer with the locked Tauri CLI.
- `build-and-sign.yml` detects nested Cordova/Tauri projects, supports `platform=android` or `platform=windows` for manual dispatch, and signs release artifacts. Optional variables `BUILD_ANDROID=false` and `BUILD_WINDOWS=false` can disable platforms.

No APK or device test is implied by a source-only test run. Verify reminder behavior on the target Android version and confirm official holiday/panchanga data against Nepal Gazette or Ministry of Home Affairs publications when using synced data.
