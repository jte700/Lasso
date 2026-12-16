// Temporary folders are deleted when the test file ends, after every app
// the tests opened has closed. Windows refuses to delete a folder holding an
// open file, and a hook that throws keeps the hooks after it from running,
// so a folder deleted before its app closes leaves the app running and the
// test file never ends.

import fs from 'node:fs';

const folders = new Set();

/** Deletes `folder` and what it holds once this test file is done. */
export function removeAtExit(folder) {
  folders.add(folder);
}

process.on('exit', () => {
  for (const folder of folders) {
    // A folder Windows still holds is left to the system, which clears its own temporary files.
    try { fs.rmSync(folder, { recursive: true, force: true }); } catch (error) { if (process.platform !== 'win32') throw error; }
  }
});
