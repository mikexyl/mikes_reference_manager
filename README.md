# Mike's Shelf

A desktop reference manager in the spirit of Zotero and Mendeley that keeps your
library **and your PDFs in your own Google Drive, OneDrive or Dropbox**. There is
no storage plan to buy: if you already have cloud storage, you already have room
for your papers.

![Adding a paper by its arXiv ID, opening it and highlighting a sentence](docs/media/demo.gif)

- **Add papers in one step.** Paste a DOI, arXiv ID, ISBN or title, or drop PDFs on
  the window. The details are looked up online, and arXiv papers come with their PDF.
- **Save from your browser.** A Chrome extension saves the paper you are reading, with
  its PDF, in one click, through your browser's sign-in to the publisher.
- **Read and annotate in the app.** Highlights, underlines, sticky notes and
  comments, with a side panel listing every annotation.
- **Organize.** Nested collections, tags, notes, search and a trash.
- **Cite in your papers.** Copy or export BibTeX that compiles as it is, or formatted
  references in IEEE, APA and other styles, with details taken from Crossref.
- **Use it on every computer.** All your computers share one library through your
  cloud folder. The app works offline and catches up when it is back online.
- **Bring your Zotero library.** Items, collections, tags, notes, PDFs and PDF
  annotations come across in one import.
- **Your files stay readable.** PDFs sit in your cloud folder with names like
  `Vaswani2017-Attention-Is-All_k3j9x2.pdf`, so you can open them from the Drive or
  OneDrive website, your phone, or any other app.

The app reaches your cloud through [rclone](https://rclone.org), which it carries
inside, so there is nothing else to install.

---

## Contents

- [Install](#install)
- [Quick start](#quick-start)
- [User manual](#user-manual)
  - [The library window](#the-library-window)
  - [Adding papers](#adding-papers)
  - [Saving from your browser](#saving-from-your-browser)
  - [Editing details](#editing-details)
  - [Collections and tags](#collections-and-tags)
  - [Notes](#notes)
  - [Files](#files)
  - [Reading and annotating](#reading-and-annotating)
  - [Syncing between computers](#syncing-between-computers)
  - [Importing from Zotero](#importing-from-zotero)
  - [Citing in your papers](#citing-in-your-papers)
  - [Settings](#settings)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Where your data lives](#where-your-data-lives)
- [Troubleshooting](#troubleshooting)
- [Limitations](#limitations)
- [Development](#development)
- [License](#license)

---

## Install

Download the file for your computer from the
[latest release](https://github.com/mikexyl/mikes_reference_manager/releases/latest).
Each one carries everything it needs, rclone included.

| Computer                             | File                                   |
| ------------------------------------ | -------------------------------------- |
| Mac with Apple silicon (M1 or later) | `MikesShelf-<version>-arm64.dmg`       |
| Mac with an Intel processor          | `MikesShelf-<version>-x64.dmg`         |
| Linux, 64-bit                        | `MikesShelf-<version>-x86_64.AppImage` |

Not sure which Mac you have? Apple menu → **About This Mac**: "Chip: Apple M…"
means Apple silicon, "Processor: … Intel …" means Intel.

### macOS

1. Open the `.dmg` and drag **Mike's Shelf** into **Applications**.
2. Open it from Applications. The app is not notarized by Apple (that needs a paid
   Apple developer account), so the first time macOS refuses and says it could not
   verify the app. Click **Done**.
3. Open **System Settings → Privacy & Security**, scroll down to the message about
   Mike's Shelf and click **Open Anyway**, then confirm.

From then on it opens normally. On macOS 14 and older you can instead Control-click
the app in Applications, choose **Open**, and click **Open** again.

If macOS says the app "is damaged", or later complains about `rclone`, clear the
download flag in Terminal and open it again:

```bash
xattr -dr com.apple.quarantine "/Applications/Mike's Shelf.app"
```

### Linux (AppImage)

The AppImage is a single file that runs on any 64-bit Linux desktop without
installing anything. Put it wherever you like (for example `~/Applications/`), make
it executable and start it:

```bash
chmod +x MikesShelf-*.AppImage
./MikesShelf-*.AppImage
```

If it does not start, see [Troubleshooting](#troubleshooting).

### Build from source

Building needs [Node.js](https://nodejs.org) 22 or newer; the finished app does not.

```bash
git clone https://github.com/mikexyl/mikes_reference_manager.git
cd mikes_reference_manager
npm install
npm run dist:linux   # Linux: dist/MikesShelf-<version>-x86_64.AppImage
npm run dist:mac     # on a Mac: dist/MikesShelf-<version>-{arm64,x64}.dmg
```

Windows (`npm run dist`, an installer) has not been tested yet.

### Run without packaging

```bash
npm install
npm run build && npm start
```

This uses `rclone` from your `PATH` (or the path set in
[Settings → General](#settings)).

---

## Quick start

### 1. Connect your cloud account

Open **Settings** (the gear at the top right, or <kbd>Ctrl</kbd>+<kbd>,</kbd>) and go
to **Cloud storage**.

1. Under **Accounts**, pick Google Drive, OneDrive or Dropbox, give the account a
   short name (for example `gdrive`) and click **Connect account**.
2. Your web browser opens the provider's sign-in page. Sign in and allow access,
   then come back to the app. The account now shows **Connected**.

If you already use rclone, your existing rclone accounts are listed too. If one
shows **Sign-in expired**, click **Reconnect**.

![Settings, Cloud storage tab](docs/media/settings-cloud.png)

### 2. Choose where the library lives

Click **Use for library** next to the account, keep the folder name
`MikesShelf` (or type another), and click **Use this location**. The folder
is created in your cloud storage if it does not exist.

### 3. Add your first paper

Paste a DOI or arXiv ID, for example `1706.03762`, into the box at the top of the
library and press <kbd>Enter</kbd>.

### 4. Coming from Zotero?

Open **Settings → Import from Zotero** and click **Import**. See
[Importing from Zotero](#importing-from-zotero).

### On your other computers

Install the app, connect the **same** cloud account and choose the **same** folder.
The library appears; PDFs are downloaded the first time you open them.

---

## User manual

### The library window

![The library window](docs/media/library.png)

The window has three parts:

- **Sidebar** (left). **My Library** shows everything. **Unfiled** shows items that
  are in no collection. Below are your **Collections** and the **Trash**. At the
  bottom is the **Tags** list; click tags to show only items that have all of them,
  and type in **Filter tags** to find a tag in a long list.
- **Item list** (middle). Click a column heading to sort by it, and click again to
  reverse the order. <kbd>Ctrl</kbd>-click and <kbd>Shift</kbd>-click select several
  items. The search box (<kbd>Ctrl</kbd>+<kbd>F</kbd>) matches words in the title,
  authors, publication, year, DOI, arXiv ID, abstract, tags and notes. A red PDF
  icon means the item has a PDF, and a dot next to it means the item has notes.
- **Details** (right). Everything about the selected item: type, title, authors,
  date, identifiers, abstract, collections, tags, files and notes.

The app follows your system's light or dark theme.

![The library in dark mode](docs/media/library-dark.png)

### Adding papers

**From an identifier or title.** Type or paste into the box at the top of the
library (**Add by DOI, arXiv ID, ISBN, URL or title…**) and press <kbd>Enter</kbd>.
It understands:

| You paste                                          | Example                                                                |
| -------------------------------------------------- | ---------------------------------------------------------------------- |
| a DOI, with or without the `https://doi.org/` part | `10.1109/TRO.2021.3075644`                                             |
| an arXiv ID or arXiv link                          | `1706.03762`, `arXiv:1706.03762v7`, `https://arxiv.org/abs/1706.03762` |
| a link that contains a DOI                         | `https://link.springer.com/article/10.1007/...`                        |
| an ISBN                                            | `9780262035613`                                                        |
| anything else                                      | it is searched as a title, and the best match is added                 |

Metadata comes from doi.org (Crossref and DataCite), arXiv, and Open Library for
books. For arXiv papers the PDF is downloaded and attached as well.

**arXiv papers that have been published** get the published version's details: the
journal or conference, volume, pages and DOI, so the item shows where the paper
appeared. The arXiv ID and arXiv's PDF stay with it. The published version is found
from the DOI the authors gave arXiv, from [OpenAlex](https://openalex.org) (which
links preprints to their published versions), or by searching Crossref for the same
title and first author. A paper that only appeared on arXiv, or at a venue without
DOIs (NeurIPS, for one), stays a preprint, with the venue arXiv lists in its notes.
Only the arXiv ID, or the title and first author, are sent to these services.

**From PDF files.** Click **Add files**, or drag PDFs from your file manager and drop
them anywhere in the window. The app looks for a DOI or arXiv ID inside each PDF and
fills in the details from it; failing that, it searches by the PDF's title. If
nothing is found the item is named after the file, and you can fill in the rest
yourself.

If a collection is open in the sidebar, new items go into that collection.

**Duplicates.** If a paper with the same DOI or arXiv ID is already in your library,
nothing new is created; you get a message and the existing item is selected.

### Saving from your browser

The **Mike's Shelf Connector** extension for Chrome (Edge and Brave work too)
adds a button to the browser's toolbar. On a paper's page, click it: the paper is saved
to your library, with its PDF when the page offers one. The app has to be running.

**Install it once.** The extension isn't in the Chrome Web Store, so you load it from
the folder that comes with the app:

1. In the app, open Settings → **Browser** and click **Get the extension folder**. This
   puts a copy of the extension in the app's data folder and opens it.
2. In Chrome, go to `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose that folder.
4. Click the puzzle-piece icon in the toolbar and pin **Mike's Shelf Connector**.

**Connect it.** The first time you click the button, the extension offers **Connect**,
and the app asks you to **Allow** it. That happens once per browser. Settings →
Browser → **Disconnect browsers** takes the permission back.

**What it saves**

| Page you are on                                                         | What you get                                                                |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| A paper on a publisher site (IEEE, ACM, Springer, Elsevier, Wiley, ...) | The details, looked up by the page's DOI, and the PDF if the page links one |
| IEEE Xplore: a paper's page, its PDF view, or the PDF itself            | The same: the details by DOI, and the PDF                                   |
| An arXiv abstract page                                                  | The details (of the published version, if there is one), and arXiv's PDF    |
| A PDF open in a tab                                                     | The PDF, with details found from its address or its text, as for Add files  |
| Any other page                                                          | A **Web page** item with the title, site, author and date the page gives    |

Your browser downloads the PDF, signed in as you, so papers your university or
library gives you access to come with their PDF. When the site sends a sign-in page
instead, the app looks for the paper's free copy on arXiv and attaches that (the
popup says **free copy from arXiv**). If there is none, the item is still saved and
the popup says the PDF is missing.

If the paper is already in your library as an arXiv preprint, saving its published
version (from IEEE Xplore, say) updates that item with the venue, DOI and pages
instead of adding a second one. Likewise, a paper saved earlier as a plain **Web page**
(as IEEE Xplore pages were before the extension could read them) becomes the paper
when you save its page again, keeping its notes, tags and collections.

**Choosing a collection.** **Save to** at the bottom of the popup picks the
collection, and is remembered for next time. Changing it after the paper is saved
moves the paper.

Saving a paper that is already in your library doesn't make a second copy. The popup
says **Already in your library**, adds the PDF if the item had none, and puts the item
in the chosen collection.

### Editing details

Click any field in the details pane to edit it. <kbd>Enter</kbd> saves a one-line
field, <kbd>Esc</kbd> cancels, and clicking elsewhere also saves.

- **Item type**: the menu at the top (journal article, conference paper, preprint,
  book, thesis and so on).
- **Authors**: one per row as `Family, Given`. Change a row's role to Editor or
  Contributor with its menu, remove it with ×, and add more in **Add author**.
- **Links**: the DOI, arXiv and URL labels open the paper's page in your browser.
- **More fields** shows every field, including empty ones (volume, issue, pages,
  ISBN, ISSN, citation key and so on).
- **Update metadata** looks the item up online again by its DOI, arXiv ID or title
  and fills in the fields. For an arXiv preprint that has since been published, this
  brings in the journal or conference. It is also in the item's right-click menu as **Update
  metadata online**.

**Deleting.** Press <kbd>Delete</kbd>, or right-click and choose **Move to Trash**.
Items in the Trash can be restored (right-click → **Restore**). To delete for good,
open the Trash, select the items (<kbd>Ctrl</kbd>+<kbd>A</kbd> selects all) and
choose **Delete permanently…**; this also removes their files from the cloud.

### Collections and tags

**Collections** are folders for items. An item can be in any number of collections,
and removing it from one does not delete it.

- Click **+** next to **Collections** to make one. Right-click a collection for **New
  subcollection**, **Rename** and **Delete collection** (the items stay in your
  library).
- Drag a collection onto another to nest it, or onto empty space in the Collections
  area to move it back to the top.
- Add items by dragging them onto a collection, or right-click → **Add to
  collection**. Inside a collection, right-click → **Remove from this collection**.
- A collection shows the items of its subcollections too.

**Tags** are added in the details pane: type in **Add tag** and press
<kbd>Enter</kbd>; × removes one. Click tags in the sidebar's tag list to filter.

### Notes

In the details pane, click **Add note** under **Notes** and write; the small
toolbar has bold, italics and bullet lists. The note is saved when you click
**Done** or anywhere else. **Edit** (or a double-click on the note) changes it, and
**Delete** removes it. Notes are included in the search.

### Files

The **Files** section of the details pane lists an item's attachments.

- Click a PDF to open it in the built-in reader.
- The open-externally button opens a file with your system's default program.
- To attach a file to an existing item, drop it onto the item's row in the list.
- PDFs are uploaded to your cloud folder in the background. On your other computers
  they are downloaded the first time you open them, and kept for next time.

### Reading and annotating

Double-click an item (or select it and press <kbd>Enter</kbd>) to open its PDF in a
new tab. Close the tab with × or <kbd>Ctrl</kbd>+<kbd>W</kbd>. You can have several
papers open at once.

![Reading with highlights, comments and a sticky note](docs/media/reader.png)

**Highlighting and underlining.** Select text with the mouse. A small bar appears
next to the selection: click a colour to highlight, **Underline** to underline, or
**Copy** to copy the text. To highlight a lot of text quickly, turn on the
**highlight tool** (the pen button): every selection then becomes a highlight in the
current colour, picked from the colour dots in the toolbar.

**Sticky notes.** Click the **note tool** (the speech-bubble button), then click on
the page where the note should go, and type in the side panel.

**The annotations panel** (left; toggle it with the first toolbar button) lists
every annotation on the paper in page order. Click one to jump to it. The selected
annotation lets you add a comment, change its colour, or delete it (the bin button,
or <kbd>Delete</kbd>). Clicking a highlight on the page selects it as well.

**Finding and zooming.** <kbd>Ctrl</kbd>+<kbd>F</kbd> searches the document
(<kbd>Enter</kbd> next, <kbd>Shift</kbd>+<kbd>Enter</kbd> previous). Zoom with the
toolbar, the **Fit width** menu, or <kbd>Ctrl</kbd>+<kbd>+</kbd> /
<kbd>Ctrl</kbd>+<kbd>-</kbd> / <kbd>Ctrl</kbd>+<kbd>0</kbd>. Type a page number in
the page box to go there.

Annotations are saved as you make them and sync like everything else. They are kept
in the library, not written into the PDF, so the PDF file itself never changes.

### Syncing between computers

Every change is saved on your computer first and uploaded in the background, so the
app is just as fast offline. The status bar at the bottom right shows what is going
on: **Synced just now**, **Syncing…**, the number of changes or files still to
upload, or a problem. Click it to sync immediately.

By default the app syncs every 5 minutes and shortly after each change; you can
change the interval in [Settings → General](#settings).

- **Adding a computer**: install the app there, connect the same cloud account and
  choose the same folder (Settings → Cloud storage). Everything downloads, except
  PDFs, which come when you open them.
- **Editing on two computers at once**: if the same item is changed on two computers
  before either has synced, the change made later wins for that item. Changes to
  different items never interfere.
- **Moving the library** to another account or folder: choose the new location in
  Settings → Cloud storage, tick **Copy files from the current location**, and click
  **Use this location**.

### Importing from Zotero

Open **Settings → Import from Zotero**. The app finds your Zotero data folder (the
one in Zotero's preferences, usually `~/Zotero`); use **Choose Zotero data
folder…** if it is somewhere else. Choose what to bring across:

- **PDFs and other files**
- **PDF highlights and annotations**: highlights, underlines, notes and ink drawings
  made in Zotero's reader appear in this app's reader.
- **Notes**
- **Web page snapshots** (off by default)

Then click **Import**. Collections, subcollections and tags always come across.

Things to know:

- Zotero is never modified. The app reads a copy of Zotero's database, so Zotero can
  stay open.
- Running the import again later only adds items that are new since last time.
- PDFs are hard-linked rather than copied when possible, so the import does not take
  extra disk space. They are then uploaded to your cloud folder in the background,
  about 500 MB at a time; the status bar shows how many are left. A few GB can take
  a while; you can keep working meanwhile, and closing the app just pauses it.
- Attachments that Zotero never downloaded to this computer are skipped; the summary
  at the end says how many.

### Citing in your papers

Select one or more items and right-click:

- **Copy BibTeX** (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd>): BibTeX entries to
  paste into your `.bib` file.
- **Copy reference**: formatted references to paste into Word, Google Docs or an
  email, in the style chosen in [Settings → General](#settings): IEEE (the default),
  APA, Chicago, Harvard, MLA, Vancouver, Nature or ACM.
- **Export BibTeX…**: saves the selected items as a `.bib` file.

To export a whole collection, subcollections included, right-click it in the sidebar
and choose **Export to BibTeX…**. Right-click **My Library** to export everything.

**Where the details come from.** What a library holds about a paper is often
incomplete: it depends on where the paper was saved from (a web page, an arXiv
listing, an old Zotero import). So for citing, the app asks
[Crossref](https://www.crossref.org), where publishers register their papers, for
each paper's record. That way the entry has the venue, volume, pages and year as
published. How it works:

- Papers without a DOI are looked up by their exact title, first author and year.
  When nothing matches exactly, the library's details are used.
- arXiv preprints are cited as preprints (`arXiv preprint arXiv:1706.03762`), unless
  the library has the published version's DOI.
- Only the DOI, or the title and first author, are sent to Crossref.
- Answers are remembered for a month, so exporting again is quick and works offline.

**The BibTeX is ready to compile** with BibTeX or biber, and with IEEEtran, natbib or
biblatex styles. The app:

- writes accented letters as LaTeX commands;
- braces acronyms and names (`{SLAM}`, `{ORB-SLAM3}`), so styles that lowercase
  titles keep them;
- writes page ranges with `--` and months as `jan`…`dec`;
- cites a chapter in conference proceedings by its proceedings title, not the book
  series.

```bibtex
@article{camposORBSLAM3AccurateOpenSource2021,
  author  = {Campos, Carlos and Elvira, Richard and Rodr{\'i}guez, Juan J. G{\'o}mez and Montiel, Jos{\'e} M. M. and Tard{\'o}s, Juan D.},
  title   = {{ORB-SLAM3}: An Accurate Open-Source Library for Visual, Visual--Inertial, and Multimap {SLAM}},
  journal = {IEEE Transactions on Robotics},
  volume  = {37},
  number  = {6},
  pages   = {1874--1890},
  year    = {2021},
  month   = dec,
  doi     = {10.1109/TRO.2021.3075644},
}
```

**Citation keys stay the same.** An item keeps its citation key, the one shown in the
details pane. Keys imported from Zotero (Better BibTeX) are kept too, so the
`\cite{…}` commands in your existing papers still work. An item without a key gets
one when it is first cited, in Better BibTeX's usual form (author, three title words,
year). The key is saved with the item, so it never changes afterwards. If two items
share a key, the app tells you, so you can change one of them.

To export exactly what your library has, without going online, turn off **Cite from
Crossref** in Settings → General. **Copy reference** always uses Crossref's
formatter, so it leaves out items without a DOI that cannot be found by title.

### Settings

Open with the gear button or <kbd>Ctrl</kbd>+<kbd>,</kbd>.

**Cloud storage**

| Setting              | What it does                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **rclone**           | The rclone version in use.                                                                                                                                          |
| **Accounts**         | Your connected cloud accounts and whether they can be reached. **Connect account** adds one, **Reconnect** renews an expired sign-in, **Use for library** picks it. |
| **Library location** | Account and folder that hold the library. **Local folder (advanced)** uses a folder on disk instead, for example one kept in sync by the Dropbox desktop app.       |

**Import from Zotero**: see [above](#importing-from-zotero).

**Browser**: for the [browser extension](#saving-from-your-browser).

| Setting                                            | What it does                                                                                                              |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **Let the browser extension save to this library** | Turns the connection on or off. It only accepts the extension, from this computer.                                        |
| **Disconnect browsers**                            | Forgets every browser you allowed; each has to connect again.                                                             |
| **Get the extension folder**                       | Copies the extension to the app's data folder and opens that folder, ready for **Load unpacked**. The path can be copied. |

**General**

| Setting                | What it does                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| **Computer name**      | A name for this computer (not used anywhere yet).                                        |
| **Sync every**         | 1, 5 or 15 minutes, every hour, or only after changes and when you click the status bar. |
| **rclone program**     | Leave empty to use the copy inside the app (or `rclone` on your `PATH`).                 |
| **rclone config file** | Leave empty for rclone's usual file (`~/.config/rclone/rclone.conf`).                    |
| **Reference style**    | The style **Copy reference** uses. See [Citing in your papers](#citing-in-your-papers).  |
| **Cite from Crossref** | Take citation details from Crossref (on by default) or only from your library.           |

---

## Keyboard shortcuts

On macOS use <kbd>Cmd</kbd> instead of <kbd>Ctrl</kbd>.

| Where    | Keys                                                       | Does                                                                                           |
| -------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Anywhere | <kbd>Ctrl</kbd>+<kbd>,</kbd>                               | Settings                                                                                       |
| Library  | <kbd>Ctrl</kbd>+<kbd>F</kbd>                               | Search the library                                                                             |
| Library  | <kbd>↑</kbd> <kbd>↓</kbd>                                  | Move through the list                                                                          |
| Library  | <kbd>Enter</kbd>                                           | Open the selected item's PDF                                                                   |
| Library  | <kbd>Ctrl</kbd>+<kbd>A</kbd>                               | Select all items in the list                                                                   |
| Library  | <kbd>Delete</kbd>                                          | Move selected items to the Trash (delete permanently, inside the Trash)                        |
| Library  | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd>              | Copy BibTeX for the selected items                                                             |
| Reader   | <kbd>Ctrl</kbd>+<kbd>F</kbd>                               | Find in the document; <kbd>Enter</kbd> / <kbd>Shift</kbd>+<kbd>Enter</kbd> for next / previous |
| Reader   | <kbd>Ctrl</kbd>+<kbd>+</kbd> / <kbd>-</kbd> / <kbd>0</kbd> | Zoom in / out / reset                                                                          |
| Reader   | <kbd>Delete</kbd>                                          | Delete the selected annotation                                                                 |
| Reader   | <kbd>Esc</kbd>                                             | Close the selection bar, deselect, and go back from the highlight or note tool                 |
| Reader   | <kbd>Ctrl</kbd>+<kbd>W</kbd>                               | Close the tab                                                                                  |

---

## Where your data lives

**In your cloud storage**, in the folder you chose (default `MikesShelf`):

```
MikesShelf/
  meta/    one small file per item and per collection (details, tags, notes, annotations)
  files/   your PDFs, named Author+Year-Title_id.pdf
```

You can browse and open the PDFs in `files/` directly, for example from the Google
Drive website or app. Please don't rename or delete files there by hand; do that in
the app.

**On each computer**, the app keeps a working copy of the library and a cache of the
PDFs you have opened:

| System  | Folder                                       |
| ------- | -------------------------------------------- |
| Linux   | `~/.config/Mike's Shelf`                     |
| macOS   | `~/Library/Application Support/Mike's Shelf` |
| Windows | `%APPDATA%\Mike's Shelf`                     |

The app was called Reference Manager before version 0.2. A computer that ran it then
keeps its `Reference Manager` folder, so nothing needs moving.

Once the status bar says **Synced**, everything in it is also in your cloud folder.
The copy of the browser extension that Chrome loads is in `browser-extension/` there.

**Your cloud sign-in** is kept by rclone in its own configuration file on this
computer (`~/.config/rclone/rclone.conf` on Linux and macOS). The app only ever
touches the library folder you chose.

---

## Troubleshooting

**The AppImage doesn't start.** Make it executable (`chmod +x MikesShelf-*.AppImage`).
AppImages need FUSE 2; on Ubuntu 22.04 install it with `sudo apt install libfuse2`,
and on Ubuntu 24.04 with `sudo apt install libfuse2t64`.

**`MESA-LOADER: failed to open ...` lines in the terminal.** Harmless. They come from
the graphics driver probing that Chromium (inside the app) does in its sandbox; the
app works normally.

**"Sign-in expired" or "Reconnect your cloud account".** Cloud providers expire
sign-ins from time to time. Open Settings → Cloud storage and click **Reconnect** on
the account. Nothing is lost: changes wait on your computer until the account is
back.

**"The file is not in the cloud yet."** The PDF was added on another computer that
hasn't finished uploading it. Open the app on that computer and let it sync.

**Large uploads to Google Drive are slow or fail with rate-limit errors.** rclone's
built-in Google access is shared by everyone who uses rclone. Create your own
(free) Google client ID with [rclone's guide](https://rclone.org/drive/#making-your-own-client-id)
and add it to the account with `rclone config`.

**The extension says "Mike's Shelf isn't running".** Open the app. If it is
open, look at Settings → Browser, which says whether the app is ready for the
extension. "Port 23120 is already in use" means another program, often a second copy
of the app, holds the connection; close it and restart the app.

**The paper is saved but the PDF is not attached.** The site sent a web page instead
of the PDF, usually because you are not signed in or have no access. Sign in, then
click the extension again: it adds the PDF to the item it saved. Or download the PDF
and drop it onto the item's row.

**The details found online are wrong or missing.** Edit the fields by hand, or put
the correct DOI in and click **Update metadata**.

---

## Limitations

This is version 0.1. Not there yet:

- Citing while you write: there are no Word or LibreOffice plugins, and no RIS
  export. Copied references are plain text, without italics.
- The browser extension is not in the Chrome Web Store (it is loaded with **Load
  unpacked**), and there is no Firefox version yet. Web pages are saved as links,
  without a copy of the page.
- Searching inside the text of PDFs.
- Drawing new ink annotations (ink drawings imported from Zotero are shown).
- Zotero group libraries, and Zotero notes that are not attached to an item, are not
  imported.
- When two computers change the same item before syncing, the later change replaces
  the whole item; changes are not merged field by field.

---

## Development

How the app is built, how the library is stored, how to run the tests, and how to
regenerate the screenshots on this page: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## License

[MIT](LICENSE). Packaged builds include [rclone](https://rclone.org), which is also
MIT-licensed.
