/**
 * Remembers answers while one piece of synchronous work runs, and forgets
 * them all when it returns or throws.
 *
 * Reading one folder for a keystroke asks for its record, its drive and its
 * rules dozens of times. Nothing else in this process can run in between, so
 * asking once gives the same answers. Nothing is kept from one piece of work
 * to the next: another Lasso sharing the library, a drive pulled out or a
 * folder switched off is seen by the next one.
 *
 * Work that waits is remembered only up to its first `await`, when it returns
 * its promise. Work that changes a remembered answer must not run inside.
 */
export class ReadOnce {
  #answers = null;

  /** Runs `work`, remembering what it asks for; work within it shares the same answers. */
  during(work) {
    if (this.#answers) return work();
    this.#answers = new Map();
    try { return work(); } finally { this.#answers = null; }
  }

  /** What `read` returns, from memory if this work asked for `key` before. A `read` that throws is asked again. */
  answer(key, read) {
    if (!this.#answers) return read();
    if (!this.#answers.has(key)) this.#answers.set(key, read());
    return this.#answers.get(key);
  }
}
