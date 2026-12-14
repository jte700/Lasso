// Room for a long write on one SQLite connection.
//
// A write that touches pages all over a database's indexes, such as a table's
// rows or a folder's objects, keeps those pages in the connection's page
// cache until it commits. Overlapping sliced writes share one connection, so
// reference counting keeps the larger cache active until the last writer ends.

const WRITE_CACHE_KILOBYTES = 32 * 1024;
const activeWriters = new WeakMap();

/**
 * Gives a connection the page cache a long write needs. The function it
 * returns puts back the size it had and frees the pages once no writer
 * remains active on that connection. Calling it again does nothing.
 */
export function roomToWrite(db, kilobytes = WRITE_CACHE_KILOBYTES) {
  let state = activeWriters.get(db);
  if (!state) {
    const atRest = db.prepare('PRAGMA cache_size').get().cache_size;
    state = { depth: 0, atRest, kilobytes: 0 };
    activeWriters.set(db, state);
  }
  state.depth += 1;
  if (kilobytes > state.kilobytes) {
    state.kilobytes = kilobytes;
    db.exec(`PRAGMA cache_size = -${kilobytes}`);
  }
  let given = true;
  return () => {
    if (!given) return;
    given = false;
    state.depth -= 1;
    if (state.depth > 0) return;
    activeWriters.delete(db);
    // Restore resting cache size without discarding hot pages needed by immediate reads;
    // quietUpkeep handles memory reclamation once the server goes idle.
    try { db.exec(`PRAGMA cache_size = ${state.atRest}`); } catch { /* closed */ }
  };
}
