// Tells the Mac app that a lasso shell has the keyboard, so its suggestion
// card stays out of the terminal while the shell draws its own (peek.js).
// A note is an empty file named by the shell's process id in a folder of the
// person's temporary folder (the same one the Mac app's NSTemporaryDirectory
// gives): there while the shell's terminal is focused, gone when it is not.
// Nothing is written to the library. The Mac app reads it in
// TerminalShellFocus.swift, and also checks that the app in front runs the
// shell, for terminals that never report focus.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const FOCUS_FOLDER = 'lasso-shell-focus';

export function shellFocus({ folder = path.join(os.tmpdir(), FOCUS_FOLDER), pid = process.pid } = {}) {
  const file = path.join(folder, String(pid));
  let holding = null;
  return {
    file,
    /** Notes that the shell's terminal has (true) or lost (false) the keyboard. */
    held(focused) {
      if (holding === focused) return;
      holding = focused;
      try {
        if (focused) {
          fs.mkdirSync(folder, { recursive: true });
          fs.writeFileSync(file, '');
        } else {
          fs.rmSync(file, { force: true });
        }
      } catch {
        // Without the note the Mac app's card may show over the terminal; nothing else changes.
      }
    },
  };
}
