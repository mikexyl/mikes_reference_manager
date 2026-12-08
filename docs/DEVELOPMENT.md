# Development

Electron + React + TypeScript, built with electron-vite. The cloud side is the
[rclone](https://rclone.org) command-line program, run as a child process.

## Getting started

```bash
npm install
npm run dev          # the app with hot reload
npm run typecheck
npm test             # unit tests
```

In development the app looks for rclone in `resources/rclone/<os>-<arch>/`
(filled by `npm run fetch-rclone`), then on your `PATH`, unless a path is set in
Settings → General.

`RM_DATA_DIR=/some/folder` runs the app with a separate library and settings, which
is handy for trying things without touching your real library (the tests use it).

## Layout

```
src/shared/      types (CSL-JSON item data, annotations, settings), helpers, the IPC API
src/main/        Electron main process
  index.ts         window, menu, IPC handlers
  library.ts       adding items, files, notes, annotations, collections, Zotero import
  store.ts         the local library: one JSON record per item/collection, outbox of changes
  sync.ts          the sync engine (records and files, through rclone)
  rclone.ts        wrapper around the rclone CLI
  accounts.ts      connecting/reconnecting cloud accounts (rclone authorize)
  metadata.ts      DOI / arXiv / ISBN / title lookups
  pdfinfo.ts       finds a DOI, arXiv ID and title inside a PDF
  zotero.ts        reads a copy of zotero.sqlite
  settings.ts
src/preload/     the contextBridge API exposed as window.api
src/renderer/    the React UI; the reader uses pdf.js's PDFViewer
tests/           vitest unit tests; e2e/smoke.mjs drives the real app with Playwright
scripts/         fetch-rclone.mjs (bundled rclone), demo-media.mjs (README images)
```

## How the library is stored

```
<remote>:<folder>/
  meta/<id>.json          one small JSON file per item or collection
  files/<Author><Year>-<Title-words>_<id>.pdf
```

- Item metadata uses CSL-JSON field names, so citation tools can read it directly.
- Annotations live inside the item's JSON, in PDF user-space coordinates (the same
  convention Zotero uses), so imported Zotero annotations need no conversion.
- Each computer uploads only the records it changed and downloads only records
  whose file changed (`rclone copy` of `meta/` into a local mirror skips files
  with the same size and modification time). If two
  computers edit the same item before syncing, the record with the later
  `dateModified` wins, with the device id breaking ties. Permanent deletions are
  kept as small tombstone records so they reach every computer.
- A sync pushes local records, pulls remote ones, deletes files of deleted items,
  then uploads pending files in batches (about 500 MB or 200 files each) until
  none are left.
- Locally, under the data folder (`~/.config/Reference Manager` on Linux):
  `library/records/` (current state), `library/outbox/` (changes not yet
  uploaded), `library/mirror/` (copy of the cloud's `meta/`), `library/files/`
  (PDF cache), `library/state.json`.

## Packaging

```bash
npm run dist:linux     # dist/ReferenceManager-<version>-x86_64.AppImage
npm run dist           # installers for the OS you are on
```

The app ships its own rclone from `resources/rclone/<os>-<arch>/`, so a new machine
needs nothing else installed. `dist` runs `scripts/fetch-rclone.mjs` first, which
downloads the official static rclone build from downloads.rclone.org and checks it
against the published SHA256 sums. It skips the download if a binary is already
there; to replace it with the latest release:

```bash
FORCE=1 npm run fetch-rclone
```

The AppImage needs FUSE 2 (`libfuse2`). Build the macOS and Windows installers on
those systems.

## Tests

```bash
npm test                       # unit tests, incl. two-computer sync through a folder with real rclone
npm run build && npm run e2e   # drives the real app window with Playwright (needs network)
RM_APP_EXECUTABLE=dist/linux-unpacked/reference-manager npm run e2e   # same, against the packaged app
```

The end-to-end test adds papers by arXiv ID and DOI, checks that the PDF text
layer lines up with the rendered page, highlights text, syncs to a local folder
standing in for the cloud, and opens the library on a second "computer".

## Screenshots and demo GIF

The images in the README come from a demo library of well-known open-access papers,
with an rclone `alias` remote pointing at a temporary folder standing in for the
cloud account:

```bash
npm run build
node scripts/demo-media.mjs        # writes docs/media/*.png and demo.gif (needs network and ffmpeg)
SKIP_GIF=1 node scripts/demo-media.mjs   # screenshots only
```
