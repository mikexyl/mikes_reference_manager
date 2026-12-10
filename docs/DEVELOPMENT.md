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
src/shared/      types (CSL-JSON item data, annotations, settings), helpers, the IPC API,
                 bibtex.ts (CSL-JSON to BibTeX, LaTeX escaping, Better BibTeX-style keys)
src/main/        Electron main process
  index.ts         window, menu, IPC handlers
  library.ts       adding items, files, notes, annotations, collections, Zotero import
  store.ts         the local library: one JSON record per item/collection, outbox of changes
  sync.ts          the sync engine (records and files, through rclone)
  rclone.ts        wrapper around the rclone CLI
  accounts.ts      connecting/reconnecting cloud accounts (rclone authorize)
  metadata.ts      DOI / arXiv / ISBN / title lookups; preprint <-> published version
  citations.ts     citing: Crossref records and search, keys, BibTeX, formatted references
  pdfinfo.ts       finds a DOI, arXiv ID and title inside a PDF
  zotero.ts        reads a copy of zotero.sqlite
  connector.ts     the local server the browser extension talks to (127.0.0.1:23120)
  webpage.ts       reads a page the extension captured: Highwire, Dublin Core, PRISM, JSON-LD, the URL
  settings.ts
src/preload/     the contextBridge API exposed as window.api
src/renderer/    the React UI; the reader uses pdf.js's PDFViewer
extension/       the Chrome extension (Manifest V3, plain JavaScript, no build step)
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
- Locally, under the data folder (`~/.config/Mike's Shelf` on Linux, or
  `Reference Manager` on computers set up before the rename): `library/records/`
  (current state), `library/outbox/` (changes not yet uploaded), `library/mirror/`
  (copy of the cloud's `meta/`), `library/files/` (PDF cache), `library/state.json`.

## Browser extension

`extension/` is a Manifest V3 extension in plain JavaScript, so there is nothing to
build. While working on it, load it with **Load unpacked** straight from the
repository, and click its reload button in `chrome://extensions` after changing
`background.js`.

The packaged app carries it in `resources/browser-extension/`. Settings → Browser
copies it to `<data folder>/browser-extension/`, because Chrome keeps reading an
unpacked extension from where it was loaded and an AppImage is mounted somewhere new
each time it starts. At start-up the app refreshes that copy when `version` in
`manifest.json` differs, so bump the version with every change to the extension.

How a save goes:

1. The popup asks the service worker (`background.js`) to save the tab, then follows
   its progress in `chrome.storage.session`, so closing the popup doesn't stop it.
2. The service worker reads the page's `<meta>` tags, JSON-LD and address with
   `chrome.scripting.executeScript` and posts them to the app. IEEE Xplore has no
   citation tags, so there it also sends the record the paper page embeds
   (`xplGlobal.document.metadata`, trimmed to the paper's fields). The PDF view
   (`stamp.jsp`) and the PDF (`getPDF.jsp`) carry no record, so it fetches the paper
   page `/document/<arnumber>/` from inside the tab and reads it from there.
3. The app (`webpage.ts`, `Library.saveWebPage`) finds a DOI, arXiv ID or ISBN, looks
   it up as the add box does, fills gaps from the page's own tags, and creates the
   item; a page without an identifier becomes an item from its tags. It answers with
   the PDF link it found (`citation_pdf_url`, IEEE's, or arXiv's).
4. The service worker downloads the PDF with the browser's cookies, follows HTML
   viewer frames if the site wraps the PDF in one (IEEE does), tries from inside the
   page as a last resort, and posts the bytes to the app. If that fails (no
   subscription), it asks the app for `/findPdf`, which looks for the paper on arXiv
   (`findArxivCopy`: OpenAlex's link from the DOI, else an arXiv search by title words
   and first author, each checked against the title) and attaches arXiv's PDF.

An arXiv ID is looked up with `lookupArxivPaper`: arXiv's record, replaced by the
published version's when one is found (the DOI in arXiv's `arxiv:doi`, OpenAlex's
work for `10.48550/arXiv.<id>`, or a Crossref search for the same title, first
author and years, journal and proceedings records only), keeping the arXiv ID and
PDF. Every candidate is checked with `sameWork` (titles nearly equal both ways)
before it is used. Saving a published version of a paper that is in the library as a
preprint updates that item (`findPreprintOf`, `upgradePreprint`).

The page is interpreted in the app rather than the extension, so better detection
ships with the app and the extension rarely needs reloading.

Every web page can send requests to 127.0.0.1, so the server refuses requests that
carry a web page's `Origin`, requires `Host` to be `127.0.0.1` or `localhost` (against
DNS rebinding), sends no CORS headers, and wants a bearer token for everything except
`/ping` and `/pair`. The token is made when you **Allow** the extension's `/pair`
request in the app's dialog, and is kept in `settings.json` (`connectorToken`) and in
the extension's `chrome.storage.local`. `RM_CONNECTOR_PORT` moves the server, but the
extension has port 23120 written in.

| Endpoint                                   | What it does                                                   |
| ------------------------------------------ | -------------------------------------------------------------- |
| `GET /connector/ping`                      | App name and version, and whether the token is valid           |
| `POST /connector/pair`                     | Asks the user in a dialog; returns the token                   |
| `GET /connector/collections`               | Collections in sidebar order, with their depth                 |
| `POST /connector/save`                     | `{ page, collectionId }`: the item, and a PDF link to download |
| `POST /connector/attach?itemId&url`        | PDF bytes, attached to the item                                |
| `POST /connector/savePdf?url&collectionId` | PDF bytes of a PDF open in a tab, saved as a new item          |
| `POST /connector/findPdf`                  | `{ itemId }`: attaches the free copy from arXiv, or 404        |
| `POST /connector/move`                     | `{ itemId, add, remove }`, for changing Save to after saving   |

**Publishing.** Installing without Developer mode needs the Chrome Web Store: a
one-time US$5 developer registration, a review (host access to all sites, which this
extension needs to download PDFs with your sign-in, gets a closer look), a privacy
policy and store images. Edge Add-ons and Firefox Add-ons don't charge. Firefox runs
background scripts rather than a service worker, so it needs a small manifest change.

## Packaging

```bash
npm run dist:linux     # dist/MikesShelf-<version>-x86_64.AppImage
npm run dist:mac       # on a Mac: dist/MikesShelf-<version>-{arm64,x64}.dmg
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

The icon (four books standing as an M) is drawn in `build/icon.svg`. `icon-mac.svg`
is the same tile on Apple's icon grid, with its shadow, and `icon-small.svg` is a
simpler version for the extension's 16 and 32 px icons. After changing them, render
the PNGs:

```bash
rsvg-convert -w 512 -h 512 build/icon.svg -o build/icon.png
rsvg-convert -w 1024 -h 1024 build/icon-mac.svg -o build/icon-mac.png
for s in 16 32; do rsvg-convert -w $s -h $s build/icon-small.svg -o extension/icons/$s.png; done
for s in 48 128; do rsvg-convert -w $s -h $s build/icon.svg -o extension/icons/$s.png; done
```

There is no Apple Developer ID, so the Mac app is signed ad hoc (`identity: '-'` in
`electron-builder.yml`): Apple silicon refuses to run unsigned code at all, and an ad
hoc signature is enough for that. It is not notarized, so Gatekeeper asks once on
first open (the README explains Open Anyway). With a Developer ID, set `identity`,
turn `hardenedRuntime` back on and add notarization.

### Releases

`.github/workflows/release.yml` builds on GitHub Actions: both Mac DMGs on a macOS
runner (Apple silicon; the Intel app is built there too), and the AppImage on Ubuntu.
On the Mac runner it checks the signatures and runs the end-to-end test against the
packaged app, the Intel one under Rosetta. On Ubuntu it runs the typecheck and the
unit tests with the latest rclone.

To make a release, bump `version` in `package.json`, commit, and push a matching tag:

```bash
git tag v0.2.0 && git push origin v0.2.0
```

The workflow then creates a draft release with the three files attached; check it and
press **Publish release**. **Run workflow** on the Actions tab builds the same files
without a release, as workflow artifacts.

## Citations

- Copy BibTeX, Copy reference and Export BibTeX go through `Citations` in
  `src/main/citations.ts`. For an item with a DOI it uses Crossref's REST record
  (`api.crossref.org/works/<doi>`), merged with the library's copy: the library keeps
  its citation key, its DOI spelling, and its author names when they carry accents the
  publisher dropped. Items without a DOI are searched by title and first author, and
  accepted only on an exact title match (ignoring case, punctuation and spaces), the
  same first author and a year within one.
- Only Crossref is asked. DOIs registered elsewhere (DataCite: Zenodo, arXiv's
  10.48550, university repositories) are cited from the library, because those records
  are usually thinner than what the library already has.
- Formatted references come from Crossref's formatter (`doi.org` content negotiation,
  `text/x-bibliography; style=<csl id>`). citeproc-js is AGPL, so references are not
  rendered locally.
- Requests stay within Crossref's public-pool limits: one at a time, at most about
  4 lookups and 1 search a second, with retries on 429/5xx. No contact email is sent.
  Answers are cached in `<data folder>/cache/citations.json` for 30 days (7 for "not
  found"). Old copies are used when Crossref cannot be reached.
- `toBibtex` in `src/shared/bibtex.ts` is pure and covered by `tests/bibtex.test.ts`,
  using saved Crossref records in `tests/fixtures/crossref/`. The generated `.bib` was
  checked with bibtex (IEEEtran, plainnat) and biber (biblatex).

## Tests

```bash
npm test                       # unit tests, incl. two-computer sync through a folder with real rclone
npm run build && npm run e2e   # drives the real app window with Playwright (needs network)
RM_APP_EXECUTABLE=dist/linux-unpacked/mikes-shelf npm run e2e   # same, against the packaged app
npm run build && npm run e2e:extension   # the browser extension in a real Chrome (needs network, port 23120)
```

The end-to-end test adds papers by arXiv ID and DOI, copies their BibTeX and an IEEE
reference, checks that the PDF text
layer lines up with the rendered page, highlights text, syncs to a local folder
standing in for the cloud, and opens the library on a second "computer".

The extension test starts the app and Google Chrome (`CHROME=` picks another
binary), loads the extension through the DevTools protocol (Chrome no longer accepts
`--load-extension`; `Extensions.loadUnpacked` needs a pipe connection, hence the small
client in the script), answers the app's dialog itself, and saves an arXiv page, a
PLOS article into a collection, a plain web page and a PDF tab. Screenshots of the
popup go to `test-results/`.

## Screenshots and demo GIF

The images in the README come from a demo library of well-known open-access papers,
with an rclone `alias` remote pointing at a temporary folder standing in for the
cloud account:

```bash
npm run build
node scripts/demo-media.mjs        # writes docs/media/*.png and demo.gif (needs network and ffmpeg)
SKIP_GIF=1 node scripts/demo-media.mjs   # screenshots only
```
