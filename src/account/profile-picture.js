// The person's own profile picture, kept beside this Lasso's account record
// in <library>/account. Every place the Mac app draws the person at this Mac
// draws it; with none set they keep their colour and letters. Only PNG and
// JPEG are kept, told by their first bytes, never by what the request says.

import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../history/errors.js';

/** The largest picture kept. The Mac app sends a square of 512 points, far under it. */
export const PICTURE_LIMIT = 2 * 1024 * 1024;

const KINDS = [
  { type: 'image/png', extension: 'png', signature: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { type: 'image/jpeg', extension: 'jpg', signature: [0xff, 0xd8, 0xff] },
];

/** The kind of image these bytes begin as, or undefined. */
export function pictureKind(bytes) {
  return KINDS.find(({ signature }) => bytes.length > signature.length && signature.every((byte, index) => bytes[index] === byte));
}

export class ProfilePicture {
  /** @param {{ dataDir: string }} options */
  constructor({ dataDir }) {
    this.folder = path.join(dataDir, 'account');
  }

  fileFor(kind) { return path.join(this.folder, `picture.${kind.extension}`); }

  /** The kind and file of the picture kept, or null. */
  kept() {
    for (const kind of KINDS) {
      const file = this.fileFor(kind);
      try {
        const stat = fs.statSync(file);
        if (stat.isFile()) return { kind, file, stat };
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    return null;
  }

  /** What the account status says of the picture: its kind and a version that changes with it, or null. */
  stamp() {
    const kept = this.kept();
    if (!kept) return null;
    return { type: kept.kind.type, version: `${Math.round(kept.stat.mtimeMs)}-${kept.stat.size}`, updatedAt: kept.stat.mtime.toISOString() };
  }

  /** The picture's bytes and kind, or null. */
  read() {
    const kept = this.kept();
    return kept ? { bytes: fs.readFileSync(kept.file), type: kept.kind.type } : null;
  }

  /** Keeps these bytes as the picture, in place of any other; its stamp. */
  save(bytes) {
    if (bytes.length > PICTURE_LIMIT) throw new HttpError(413, 'The picture is too large. Choose one under 2 MB.');
    const kind = pictureKind(bytes);
    if (!kind) throw new HttpError(415, 'The picture must be a PNG or JPEG image.');
    fs.mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    const file = this.fileFor(kind);
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, bytes, { mode: 0o600 });
    fs.renameSync(temp, file);
    for (const other of KINDS) if (other !== kind) fs.rmSync(this.fileFor(other), { force: true });
    return this.stamp();
  }

  /** Takes the picture away, so the person's colour and letters show again. */
  remove() {
    for (const kind of KINDS) fs.rmSync(this.fileFor(kind), { force: true });
  }
}

/** The request's body as bytes, refused past `limit`. */
export async function readPictureBody(request, limit = PICTURE_LIMIT) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'The picture is too large. Choose one under 2 MB.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
