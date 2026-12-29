# RailTally desktop app (in progress, roadmap 5.1)

The same RailTally server Docker runs, started on this computer, with a window onto it.

- `src/main.ts`: Electron main process. On first run it asks where to keep the collection (Documents\RailTally suggested, or RailTally in the user folder when Documents is synced or was moved outside it; synced and network folders refused), picks a port (47817, or a free one, kept in `desktop.json`), starts the server and shows it.
- `src/server-process.ts`: the server, started with a **real Node.js**, not Electron's built-in one: Electron's crypto library (BoringSSL) has no argon2, which RailTally uses for passwords. Environment: `RAILTALLY_DESKTOP=1` with `RAILTALLY_DESKTOP_SETUP_KEY` (a fresh random key, also sent as a header from the app's window only, to RailTally's exact address: setup needs no token there; any other browser or program still does), plus the app strips other `RAILTALLY_*` and `NODE_OPTIONS` from its own environment, `RAILTALLY_HOST=127.0.0.1`, `RAILTALLY_PORT`, `RAILTALLY_PUBLIC_URL`, `RAILTALLY_DATA_DIR`.
- `src/settings.ts`: the app's own settings file (`desktop.json` in Electron's userData folder: data folder + port only), folder and port rules, and the shell's few screen texts (`src/locales/en.json`). No Electron imports, so it's tested with plain Node.

The collection never lives in Electron's userData folder: the Microsoft Store (MSIX) version deletes that folder on uninstall. The server's log goes to `logs/server.log` in userData.

## Running it while developing

```sh
npm run build        # the web app the server serves
npm run desktop      # starts Electron; the server runs with the `node` on your PATH (or RAILTALLY_NODE)
```

`npm install` may not download Electron's binary (npm's `allowScripts`); if `node_modules/electron/dist` is missing, run `node node_modules/electron/install.js` once. CI skips the download (`ELECTRON_SKIP_BINARY_DOWNLOAD`).

To try it without touching your real folder, start it with its own settings folder:

```sh
node_modules/electron/dist/electron.exe apps/desktop --user-data-dir=<some temp folder>
```

## Building the installer

```sh
npm run desktop:build    # builds the web app, then apps/desktop/build/dist/RailTally-Setup-<version>.exe
```

`scripts/build.ts` explains each step. In short:

- The server is bundled into one file with esbuild (`resources/server/app/server/src/main.mjs`), keeping the files it reads next to its code in the same relative places (migrations, web app, seed data, `package.json` for the version). Only a few packages stay outside, in `resources/server/node_modules`: the native modules better-sqlite3, sharp (with `@img/sharp-win32-x64`) and heic-decode, and pdfkit (it loads its fonts from its own folder), with their dependencies. Before making the installer, the script loads each of them with the bundled `node.exe` (pdfkit with a font), so a missing or wrong one fails the build. Build on Windows x64 only: the script refuses anything else. electron-builder never copies `node_modules` from extra files, so its `afterPack` step does.
- The official Node.js for Windows (`NODE_VERSION` in the script) is downloaded once into `build/cache`, checked against the SHA-256 pinned in the script, and only `node.exe` + its licence go in `resources/node`. When a Node 24 security release comes out, update `NODE_VERSION` and `NODE_ZIP_SHA256` together (the hash from that release's `SHASUMS256.txt` on nodejs.org).
- The window's code (`main.ts`, `settings.ts`) is bundled to `main.mjs` in the app's asar; it imports only `@railtally/server/db-location` from the server, so it never loads the native modules.
- electron-builder makes an NSIS installer: per user, folder can be changed, never deletes the collection folder. The icon is made from `apps/web/public/favicon.svg`.

Nothing is signed yet, so Windows shows "unrecognized app" (More info → Run anyway).

`node apps/desktop/scripts/smoke.ts` tests the built installer. It runs only on a computer where RailTally isn't installed (a CI runner or a spare PC), because the installer replaces an installed RailTally whatever folder it's given; it refuses otherwise. It installs it silently into a temp folder, starts the installed `RailTally.exe` and drives its window through Chrome's debugging port (Playwright): the web app loads, setup with a password, opening without signing in, a password sign-in, the bundled reference lists, a photo upload, an insurance PDF. Then it closes the app, uninstalls (also after a failure), and checks the collection folder is kept. The temp folder must have no spaces (NSIS's `/D=` can't take quotes). To look at the window yourself (same rule): `RailTally-Setup-<version>.exe /S /D=<some folder>`, start `RailTally.exe --user-data-dir=<another folder>`, then `"Uninstall RailTally.exe" /S`.

## In CI

`.github/workflows/desktop.yml` builds and smoke-tests the installer on Windows. It runs from the Release workflow (a version tag), which attaches the installer to the GitHub release and publishes nothing unless it passes, and by hand (Actions → Desktop installer → Run workflow), which keeps the installer as a download on the run for 7 days. Not on ordinary pushes: Windows minutes count double. A release tag must match the version in both `apps/server/package.json` and `apps/desktop/package.json`.

## Not done yet

Signing and the Microsoft Store, auto-update. "Serve to my network" (5.2) is in the server (`apps/server/src/network.ts` + `network-cert.ts`, Settings → Admin → Phones and other devices): HTTPS with the install's own certificate authority and a phone setup page, plus Tailscale's certificate for its name when the administrator turns it on (`tailscale.ts`).
