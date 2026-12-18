The mylasso.ca website

Vercel (project lasso-website, Root Directory "website") deploys this folder whenever main is pushed.
The site that was live before the 21 November 2026 redesign is in git history (removed from the tree on 26 November 2026).

To view it on a Mac: double-click "Open Lasso site.command" (if macOS blocks it, right-click it and choose Open). It opens the site at http://localhost:8765. Close the Terminal window to stop it.

Anywhere else: in this folder run  python3 -m http.server 8765  and visit http://localhost:8765.

Accounts (/account/ and /api/account) need Postgres: set DATABASE_URL on the Vercel project and run the migrations once with
  npm install && DATABASE_URL=... npm run migrate
in this folder (again whenever db/migrations gains a file). See docs/accounts.md in the repository.

Opening index.html directly will not work fully; the browser blocks the 3D mascot and the demos without a local server. An internet connection is needed for the fonts and the 3D mascot library. The waitlist and share links need the Vercel functions in api/, so they only work when deployed.

The homepage's films are drawn to look like screen recordings of Lasso, close up on a corner of the window with
the rest out of focus: the first film (hero) and every "More than autocomplete" card (picker, switcher, cloud,
writer, dictation, provenance, share, loop, mcp). Each film's shape follows its place: the hero is 16:10 and every
feature's film is square, one feature to a row; the square loop film is the one the homepage, /loop/ and provenance
pages show. loop-wide (The Loop framed 2:1 at 2880 by 1440, for the full-width bands the homepage once had) is no
longer on any page. Each is media-src/recordings/films/<name>.js, played by
media-src/recordings/film.html with the shared pieces in kit.js and kit.css: an Outlook window built in HTML from its
toolbar glyphs (real/outlook), Lasso's card, pills, menus, picker, pill and The Loop drawn to the Mac app's numbers,
and a made-up sender (Alex Rivera at riverbend.co). Make one again with
  node media-src/recordings/render.mjs video <name>
which writes assets/media/<name>-light.mp4, <name>-dark.mp4 and their .webp posters (about a minute a theme; it
serves itself). Each film is written as .<name>-<theme>.part.mp4 and renamed once whole, so a page open meanwhile
keeps the old film rather than a half-written one, which would sit frozen on its poster. render.mjs poster <name> makes only the posters, and render.mjs stills <name> <dir> <ms,...> saves
frames to look at. It needs Google Chrome, ffmpeg, Microsoft Outlook (its Aptos font), ChatGPT and Claude (their
logos); they are read from the apps while rendering and never copied here. Figtree comes from desktop/Fonts.

The link preview Messages plays when mylasso.ca is sent (og/preview.mp4, with og/preview.png for apps that show a
still; the tags are in index.html's head) is media-src/recordings/films/og.js: the mascot hops off the wordmark, leaps
into a folder that bursts, and "Lasso" springs back out on the letter springs of The Loop page's logo. Make it again
with  node media-src/recordings/render.mjs og  (about half a minute). Messages keeps the previews it has fetched, so
look at a change through an address it has not seen, such as https://www.mylasso.ca/?v=3, and raise the ?v= on the
tags' file addresses when the files change.

The other pages' card pictures and clips are drawn from media-src/scenes.html. To make them again after changing a
scene: start the site as above, then run  node media-src/render.mjs  (or name scenes: node media-src/render.mjs
writer loop). It needs Google Chrome and ffmpeg. Its writer, picker, provenance, share, loop and mcp scenes no longer
make the homepage's media, so a bare run leaves them out; naming one would overwrite the recording of the same name.
media-src is not deployed (.vercelignore).

media-src/hero-film is the earlier first film, the same story in TextEdit, kept for reference.
