# Lasso for Windows

The Windows app does what the Mac app does, drawn with Windows' own controls. It is a native WPF program over the same local server (`src/`), which reads the folders, ranks the suggestions and makes the links.

## Install and run

- **Installer:** `Lasso-Setup.exe`, for the current user, with no administrator rights.
- **From the ZIP:** extract all of `Lasso-win-x64.zip` and open `Lasso.exe`, or run `powershell -NoProfile -File .\install.ps1` in the extracted folder for a Start menu entry (`-DesktopShortcut` adds one on the desktop, `-Uninstall` removes the app and keeps your library).

Lasso needs Windows 10 version 1809 or later. .NET and Node.js are inside the package. Connect 3rd Party Apps, PDF pages and the printed report of Check a Document use the Microsoft Edge WebView2 Runtime, which Windows 11 includes and the installer adds where it is missing. A build without a signing certificate shows SmartScreen's warning the first time.

Lasso is always on, as on the Mac: it starts when you sign in and runs until you choose **Quit Lasso**. After that, `Ctrl+L` starts it again. Windows' **Startup apps** can switch this off. The app also puts the `lasso` command on your `PATH` and **Lasso, Check a Document** in File Explorer's **Send to** menu. Uninstalling takes all of these out again.

## What is where

| | |
|---|---|
| Notification-area icon | The panel: work directories and their colours, external drives, cloud folders, connected apps, Suggest While Typing, The Loop, Settings, Quit |
| While you type, in any app | The suggestion card, its preview, sheets and passages to highlight, the switcher, AI writers, sharing, and brackets around AI-written text |
| The Loop (`Ctrl+Shift+L`) | Sources, Recent Changes, Review Changes, Links, Needs Review, Network and a terminal |
| Settings | The same pages as on the Mac |
| Check a Document | Who wrote a document: from the panel, Send to, or a file dropped on the window or on Lasso's shortcut |

## Keys

Settings → Shortcuts lists every key. Where a Mac key has no Windows counterpart, Lasso uses these:

| Mac | Windows | What it does |
|---|---|---|
| `fn →` / `fn ←` | `End` / `Home` | Go into a suggestion, or step back |
| `⇧fn →` / `⇧fn ←` | `Shift+End` / `Shift+Home` | Choose words from a line |
| `fn ⇥` | `Alt+Down` | Highlight a spreadsheet's cells |
| `⌥⇥` | ``Alt+` `` | Choose where suggestions come from; Windows keeps `Alt+Tab` |
| `⌘↩`, `⇧⌘↩`, `⌘Z` | `Ctrl+Enter`, `Ctrl+Shift+Enter`, `Ctrl+Z` | Insert plain, share a link, undo |
| `⇧⌘Z` | `Ctrl+Y` | Redo |
| `⌃⌘S` | `Ctrl+B` | Show or hide The Loop's sidebar |

`F4` opens the source on Windows only. Home, End and the rest are taken only while a card is showing.

## What differs from the Mac

- **Slide and Word pages** are drawn by PowerPoint and Word, so they need Microsoft Office on the PC. Without it, Lasso shows the text it read from the file.
- **Video transcripts** are made by macOS's speech model. A video indexed on a PC has no transcript, so its words are not suggested.
- **Words on a slide's picture** cannot be highlighted on the picture itself; the slide's text beside it can.
- **Apple Calendar and iCloud files kept only online** are read on a Mac only.
- **AirDrop and Quick Look** have no Windows equivalent. A link is copied, inserted or put in an email, and a file opens in its app.
- **Google Docs and Slides** draw their text themselves. Lasso can work in them only as far as they describe it to Windows' accessibility tools.
- **Dropping a file on the notification-area icon** is not possible in Windows; use Send to, or drop it on the Check a Document window.

## Build

On Windows with PowerShell 7 and the .NET 8 SDK, from the repository root:

```powershell
pwsh -NoProfile -File desktop/windows/build.ps1
```

This downloads the Node.js named in `runtime-lock.json` and checks it, runs the application and logic tests, publishes the app, starts the packaged server on a scratch library, and writes `dist/windows/Lasso-win-x64` with its ZIP and checksum. `package-installer.ps1` makes the installer (see [releasing](../../docs/releasing.md)).

`LASSO_MICROSOFT_CLIENT_ID`, `LASSO_GOOGLE_CLIENT_ID`, `LASSO_GOOGLE_CLIENT_SECRET` and `LASSO_DROPBOX_CLIENT_ID`, when set, are built in so people can sign in to those apps at once.

## Checks

```powershell
# Rules that need no window. These run on a Mac or Linux too.
npm run desktop:windows:test

# On a Windows desktop, against a package build.ps1 made. Each uses a scratch library.
dotnet run --project desktop/windows/BrowserTests/Lasso.BrowserTests.csproj -- surfaces --package dist/windows/Lasso-win-x64 --pictures pictures
dotnet run --project desktop/windows/BrowserTests/Lasso.BrowserTests.csproj -- edge --package dist/windows/Lasso-win-x64
dotnet run --project desktop/windows/BrowserTests/Lasso.BrowserTests.csproj -- chrome --package dist/windows/Lasso-win-x64
```

`surfaces` opens every window and page and saves a picture of each. `edge` and `chrome` type into a page with real keystrokes and accept with `Tab`; leave the keyboard alone while they run. `.github/workflows/windows.yml` runs the build, `surfaces` and `edge` on every pull request that touches the app.

Still to be checked by hand before a release: Word, Outlook and Notepad, an input method such as Japanese, two screens at different scales, password fields, the installer's upgrade and uninstall, and signing in to connected apps.

To try the app on a scratch library, set `LASSO_DATA_DIR` to a full folder path before starting `Lasso.exe`; its settings and logs go in there too.

## Files it keeps

In `%APPDATA%\Lasso`, or in `%LOCALAPPDATA%\Lasso` when an earlier version left a library there:

- `data`: the library (SQLite history and source copies), shared with the `lasso` command and the AI tools' hooks.
- `settings.json`: how the app looks and behaves.
- `references.json`: the text you accepted and where it came from, to draw its highlights.
- `WebView2`: the browser profile of the pages it hosts.
- `logs`: diagnostics, rotated at 5 MB.

The app runs as you, and starts its server on this PC only (port 4319, or another free one). The server's private keys and sign-ins are encrypted for your Windows account. The local API has no sign-in of its own, so do not expose its port to a network.
