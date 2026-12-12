// An AI writer's citations checked against what Lasso showed it, so a link
// in the document goes to the value its words say. Models cite loosely: a
// date marked with the invoice's number, a figure written with no mark at
// all. Every value and passage the writer was shown is numbered
// (source-tools.js), so the check needs no model:
//
// - A cited phrase that says its source's value in any common form
//   (cited-values.js), names its row, or gives a date its column heading
//   holds, keeps it. One that does not moves to the shown value it holds; a
//   cell it does not hold and no other does loses its mark. A passage keeps
//   it, since a passage may be put in other words.
// - A figure or date the writer wrote without a mark is cited to the one
//   shown cell that holds it, or to the cell in the row the answer was last
//   citing when several do.
//
// The answer arrives a few characters at a time, so the words that could still
// become a figure or date are held until they cannot; the rest go at once.

import { labelHoldsDates, MONTH, plain, says, SHORTEST_WORDS, valueKey, valuesIn } from './cited-values.js';

// How far back from the end of what has arrived a figure or date may begin ("September 17th, 2026").
const REACH = 32;
// Where a figure or date may begin: a digit, or a month's name or the first letters of one at the very end.
const VALUE_START = /\d|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\b(?:j|ja|f|fe|m|ma|a|ap|au|s|se|o|oc|n|no|d|de)$/i;
// A month's name or a day's number just before a cut, which a date may go on from.
const DATE_HEAD = new RegExp(`(?:\\b${MONTH}\\.?|\\b\\d{1,2}(?:st|nd|rd|th)?,?)\\s+$`, 'i');

const isCell = (object) => object?.anchor?.kind === 'table-cell';
const rowOf = (object) => (isCell(object) ? `${object.path}\n${object.anchor.sheet ?? ''}\n${object.anchor.rowIndex}` : null);

export class CitationCheck {
  /** `sources` is the run's WritingSources: what the writer was shown, by number. */
  constructor(sources) {
    this.sources = sources;
    this.held = '';
    // The row the answer last cited, which settles a figure several rows hold.
    this.row = null;
  }

  /** Pieces from CitedText, checked: those now complete, in order. */
  push(pieces) {
    const out = [];
    for (const piece of pieces) {
      if (piece.source === undefined) { this.held += piece.text; continue; }
      out.push(...this.release(this.held.length), this.cited(piece));
    }
    out.push(...this.release(this.safeLength()));
    return out;
  }

  /** The answer has ended: what was held is checked and given back. */
  end() {
    return this.release(this.held.length);
  }

  /** How much of what is held can be let go: all of it but the word where a figure or date may be arriving. */
  safeLength() {
    const from = Math.max(0, this.held.length - REACH);
    const start = VALUE_START.exec(this.held.slice(from));
    if (!start) return this.held.length;
    // From the start of that word, so a code like BILL-1160 is never cut into a figure,
    // and from before the month and day of a date the window began inside.
    let cut = this.held.slice(0, from + start.index).search(/\S*$/);
    for (let before; (before = DATE_HEAD.exec(this.held.slice(0, cut))); ) cut = before.index;
    return cut;
  }

  shown(number) {
    return this.sources.numbered[number - 1] ?? null;
  }

  /** A cited piece with the source its words hold. */
  cited(piece) {
    const given = this.shown(piece.source);
    const words = plain(piece.text);
    const named = given && words.length >= SHORTEST_WORDS && plain(given.label).includes(words);
    if (given && (says(piece.text, given, { loose: true }) || named || labelHoldsDates(piece.text, given))) {
      this.row = rowOf(given) ?? this.row;
      return piece;
    }
    const number = this.choose((object) => says(piece.text, object));
    if (number) return { text: piece.text, source: number };
    // A cell's value can be checked, and this one is not what the words say.
    return isCell(given) ? { text: piece.text } : piece;
  }

  /** The number of the one shown object `fits`, or the one in the row last cited; null when neither settles it. */
  choose(fits) {
    const numbers = this.sources.numbered.flatMap((object, index) => (fits(object) ? [index + 1] : []));
    const inRow = numbers.find((number) => this.row && rowOf(this.shown(number)) === this.row);
    const number = inRow ?? (numbers.length === 1 ? numbers[0] : null);
    if (number) this.row = rowOf(this.shown(number)) ?? this.row;
    return number;
  }

  /** The first `length` characters held, with the figures and dates in them cited. */
  release(length) {
    const text = this.held.slice(0, length);
    this.held = this.held.slice(length);
    if (!text) return [];
    const out = [];
    let at = 0;
    for (const value of valuesIn(text)) {
      const number = this.choose((object) => valueKey(object) === value.key);
      if (!number) continue;
      if (value.start > at) out.push({ text: text.slice(at, value.start) });
      out.push({ text: text.slice(value.start, value.end), source: number });
      at = value.end;
    }
    if (at < text.length) out.push({ text: text.slice(at) });
    return out;
  }
}
