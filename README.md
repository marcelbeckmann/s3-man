# S3 Man

A dual-pane file manager for Amazon S3 (macOS and Windows). One pane shows S3, the other your local disk; drag items between them to upload or download. It uses the **AWS CLI v2**, so your existing profiles and SSO sign-in work unchanged.

## Features

- **Split view:** S3 and local panes side by side (resizable, swappable). Sort, filter, multi-select, keyboard navigation, context menus.
- **Fast folder navigation and tree view:** opening a bucket lists all of its objects once in the background ("Indexing…"; up to 100,000 objects, larger buckets keep loading one folder at a time). After that, folders open instantly and can be expanded in place with ▸ / ▾ (or → / ←). Refresh, and every change the app makes, re-reads the bucket.
- **Transfers:** drag and drop or the arrow buttons, for files and folders, with a queue, cancel and retry. Existing items at the destination prompt for *overwrite* or *skip*.
- **Edit in a new window:** open a remote text file in a Monaco editor (the VS Code editor, bundled locally) with full syntax highlighting. Save writes straight back to S3. If the object changed on S3 in the meantime you can overwrite, reload, or keep editing. Files over 5 MB and binary/non-UTF-8 files are refused.
- **Duplicate folder:** copy a folder under a new name, in the same or another bucket. The copy runs inside S3 (nothing is downloaded), with a preview of object count and size first.
- **Folder aliases:** give an S3 folder a local display name, e.g. `5c68f64a-0288-4fb4-a4f0-faa25b3dcdf0` → `DM`. Right-click a folder → *Set alias…*, or use the *Aliases* button to list, open, edit and remove them. The alias is shown in the name column (the real name stays visible next to it), in the breadcrumbs, and is searched by the filter. Aliases belong to one folder (bucket + path), two folders in the same location cannot share one, and they are stored **only on this computer** (see below) — S3 is never changed.
- Profile, region and custom endpoint (e.g. LocalStack) selection; SSO login button when a session has expired.

## Where aliases are stored

In `aliases.json` in the app's per-user data folder (macOS: `~/Library/Application Support/s3-man/`, Windows: `%APPDATA%\s3-man\`). It is a small, human-readable file:

```json
{ "version": 1, "aliases": [{ "bucket": "my-bucket", "prefix": "clients/5c68f64a-0288-4fb4-a4f0-faa25b3dcdf0/", "alias": "DM" }] }
```

Writes are atomic. If the file ever cannot be read, it is renamed to `aliases.json.corrupt-<timestamp>` (never overwritten) and the app starts with no aliases. Copy the file to carry your aliases to another machine.

## Requirements

- Node.js 20+ and npm
- AWS CLI v2 installed (the app looks in the usual install locations, then `PATH`)

## Development

```bash
npm install
npm run dev          # start the app with hot reload
npm test             # unit and integration tests
npm run coverage     # with coverage thresholds (80%)
npm run typecheck
npm run test:e2e     # builds, then drives the real app with a fake `aws` (opens windows)
```

`tests/e2e/fake-aws.mjs` is a small stand-in for the CLI backed by a JSON file. `S3MAN_AWS_BIN` points the app at it; the override is ignored in packaged builds.

### Smoke-testing a packaged build

```bash
S3MAN_E2E_EXECUTABLE="dist/mac-arm64/S3 Man.app/Contents/MacOS/S3 Man" npx vitest run --config vitest.e2e.config.ts tests/e2e/packaged.e2e.ts
```

## Packaging

```bash
npm run package:mac   # dmg (arm64 + x64)
npm run package:win   # NSIS installer (x64)
```

Release builds still need code signing (and notarization on macOS) configured in `electron-builder.yml`; none is set up yet.

### App icon

The icon is drawn in `build/icon.svg`. `build/icon.icns` (macOS), `build/icon.ico` (Windows taskbar/installer) and `build/icon.png` are generated from it, and `resources/icon.png` is the window icon used on Windows/Linux. After editing the SVG, regenerate them:

```bash
# macOS only (uses iconutil); needs the `sharp` package on NODE_PATH — it is not a project dependency
NODE_PATH=/path/to/node_modules/with/sharp node build/make-icons.mjs
```

The `.icns`/`.ico` files are committed so that packaging never has to download electron-builder's icon converter.

### Install on this Mac

```bash
npm run build
npx electron-builder --mac --dir --arm64 -c.mac.identity=null   # add -c.electronDist=node_modules/electron/dist if the Electron download is blocked
ditto "dist/mac-arm64/S3 Man.app" "/Applications/S3 Man.app"
codesign --force --deep --sign - "/Applications/S3 Man.app"      # ad-hoc signature; fine for a locally built app
```

The result is not notarized, so it is meant for the Mac it was built on; copying it to another Mac will trigger Gatekeeper warnings.

## Security notes

- The renderer is sandboxed with context isolation; it only sees the narrow API in `src/preload/index.ts`. Every IPC call is validated with zod, checked against the sender's URL, and answers with an `{ ok, data | error }` envelope that never exposes internals.
- The AWS CLI is run with `execFile` (no shell). User-controlled values are passed as `--flag=value`, local paths must be absolute, and profile, region and endpoint are validated.
- Packaged builds ship a strict Content-Security-Policy; Monaco and its workers are bundled, nothing loads from a CDN.
- Edited files are downloaded into a private temp directory that is removed when the editor closes (and cleared at start-up).

## Known limitations

- Transfer progress is per job (queued, running, done), not byte-level.
- Conflict handling offers overwrite or skip, not rename.
- Windows packaging has not been built or tested yet.
