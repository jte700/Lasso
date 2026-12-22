# Lasso

A local Node server (`src/`) indexes folders and ranks suggestions. A native Mac app (`desktop/`) and a Windows app (`desktop/windows/`) show them. The website is `website/`.

## Commands
- All Node tests: `npm test`. One file: `node --test test/<name>.test.js`
- Mac unit checks: `npm run desktop:test`
- Build the Mac app: `npm run desktop`. Changes show only after this and a relaunch.

## The user's real library
- Test on scratch data, never the user's library: set `LASSO_DATA_DIR=<scratch folder>`, or use `createApplication({ dataDir, watchProjects: false })`.
- `npm run cli` opens the user's real library unless `LASSO_DATA_DIR` is set.
- Real files to test with: `~/Desktop/Software Tests/`

## Running the Mac app
- Relaunch: quit Lasso and `LassoLauncher` by pid, then `open dist/Lasso.app`.
- Several copies can run at once. Check which one is running before testing keystrokes.
- Timing checks can fail on the first run after a build. Run twice before calling it a regression.

## Conventions
- Server responses: add fields, never rename or remove them. The Mac and Windows apps both read them.
- Suggestions never use a language model. A model writes only when the user sends a `\` prompt to a writer they chose.
- Tests use real temporary folders, deleted with `removeAtExit` (`test/fixtures/cleanup.js`), never in `t.after`, which hangs on Windows.
- `build.sh` picks up new Swift files by itself. Add them to `desktop:test` in `package.json` if they can be tested without windows.
- Commit only when asked. Format is `type: description`, on `claude/*` branches merged with `--no-ff`.

## Goes live
- Merging to `main` deploys the website through Vercel.
- Pushing a `v*` tag publishes a release (`docs/releasing.md`).
