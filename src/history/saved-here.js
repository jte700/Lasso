// Saves of Word documents made by an app on this Mac. Word keeps an owner
// file ("~$port.docx") beside a document while it has it open, so a change
// the folder watcher hears while that file is there was Word's here. It is
// looked at when the change is heard, since the capture runs seconds later,
// by when a document saved as it closed has lost its owner file.

import path from 'node:path';
import { isWordDocument, openElsewhere } from '../provenance/record-stamps.js';

export class SavedHere {
  constructor() {
    /** When a save of each file was last heard while Word had it open, by folder and path. */
    this.heard = new Map();
  }

  /** A change to `relativePath` in a folder at `rootPath` was heard now. */
  note(projectId, rootPath, relativePath) {
    if (!relativePath || !isWordDocument(relativePath)) return;
    if (openElsewhere(path.join(rootPath, ...relativePath.split('/')))) this.heard.set(`${projectId}\n${relativePath}`, Date.now());
  }

  /**
   * Whether the capture recorded at `capturedAt` (ms) holds a save heard
   * while Word had the file open here. A save heard after it is left for the
   * capture that holds it.
   */
  take(projectId, relativePath, capturedAt) {
    const key = `${projectId}\n${relativePath}`;
    const heardAt = this.heard.get(key);
    if (heardAt === undefined || heardAt > capturedAt) return false;
    this.heard.delete(key);
    return true;
  }
}
