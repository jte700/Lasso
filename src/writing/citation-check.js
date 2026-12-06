// An AI writer's citations checked against what Lasso showed it, so a link
// in the document goes to the value its words say. Models cite loosely: a
// date marked with the invoice's number, a figure written with no mark at
// all. Every value and passage the writer was shown is numbered
// (source-tools.js), so the check needs no model:
//
// - A cited phrase that holds its source's value, or names its row, keeps it.
//   One that does not moves to the shown value it holds; a cell it does not
//   hold and no other does loses its mark. A passage keeps it, since a
//   passage may be put in other words.
// - A figure or date the writer wrote without a mark is cited to the one
//   shown cell that holds it, or to the cell in the row the answer was last
//   citing when several do.
//
// The answer arrives a few characters at a time, so the words that could still
// become a figure or date are held until they cannot; the rest go at once.

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const MONTH_FIRST = new RegExp(`\\b${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi');
const DAY_FIRST = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH}\\.?,?\\s+(\\d{4})\\b`, 'gi');
const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
// A figure stands alone: not part of a word, a code like BILL-1160, or a date.
const FIGURE = /(?<![\w.-])\d(?:[\d,]*\d)?(?:\.\d+)?(?![\w-])/g;
// Figures shorter than this, written without a comma, are too common to cite on sight ("3 bills").
const SHORTEST_FIGURE = 3;
// How far back from the end of what has arrived a figure or date may begin ("September 17th, 2026").
const REACH = 32;
// Where a figure or date may begin: a digit, or a month's name or the first letters of one at the very end.
const VALUE_START = /\d|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\b(?:j|ja|f|fe|m|ma|a|ap|au|s|se|o|oc|n|no|d|de)$/i;
// A month's name or a day's number just before a cut, which a date may go on from.
const DATE_HEAD = new RegExp(`(?:\\b${MONTH}\\.?|\\b\\d{1,2}(?:st|nd|rd|th)?,?)\\s+$`, 'i');
// Cited words shorter than this are not looked for inside a value or passage.
const SHORTEST_WORDS = 3;

const plain = (text) => String(text ?? '').toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/\s+/g, ' ').trim();

const isoDate = (year, month, day) => {
  const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return Number(month) >= 1 && Number(month) <= 12 && Number(day) >= 1 && Number(day) <= 31 ? date : null;
};
const monthNumber = (name) => MONTHS.findIndex((month) => month.startsWith(name.toLowerCase().slice(0, 3))) + 1;
const figureKey = (text) => {
  const [whole, fraction = ''] = text.replace(/,/g, '').split('.');
  const trimmed = fraction.replace(/0+$/, '');
  return `${whole.replace(/^0+(?=\d)/, '')}${trimmed ? `.${trimmed}` : ''}`;
};

/** The figures and dates in `text`: where each is, and a key the same figure or date written another way shares. */
export function valuesIn(text) {
  const found = [];
  const add = (start, end, key) => {
    if (key && !found.some((other) => start < other.end && other.start < end)) found.push({ start, end, key });
  };
  for (const match of text.matchAll(MONTH_FIRST)) add(match.index, match.index + match[0].length, isoDate(match[3], monthNumber(match[1]), match[2]));
  for (const match of text.matchAll(DAY_FIRST)) add(match.index, match.index + match[0].length, isoDate(match[3], monthNumber(match[2]), match[1]));
  for (const match of text.matchAll(ISO_DATE)) add(match.index, match.index + match[0].length, isoDate(match[1], match[2], match[3]));
  for (const match of text.matchAll(FIGURE)) {
    const digits = match[0].replace(/\D/g, '').length;
    if (digits >= SHORTEST_FIGURE || match[0].includes(',')) add(match.index, match.index + match[0].length, figureKey(match[0]));
  }
  return found.sort((left, right) => left.start - right.start);
}

/** The key of a value that is a single figure or date ("22000", "CAD 22,000", "2026-08-18"); null for words. */
function valueKey(object) {
  const text = String(object?.valueText ?? '').trim();
  const values = valuesIn(text);
  if (values.length !== 1) return null;
  // Only a currency or percent sign may stand beside it.
  const rest = `${text.slice(0, values[0].start)}${text.slice(values[0].end)}`.replace(/\b[A-Z]{3}\b|[$€£%\s-]/g, '');
  return rest ? null : values[0].key;
}

const isCell = (object) => object?.anchor?.kind === 'table-cell';
const rowOf = (object) => (isCell(object) ? `${object.path}\n${object.anchor.sheet ?? ''}\n${object.anchor.rowIndex}` : null);

/** Whether `words` say what `object`'s value is. */
function holdsValue(words, object) {
  const key = valueKey(object);
  if (key) return valuesIn(words).some((value) => value.key === key);
  const said = plain(words);
  const value = plain(object?.valueText);
  if (!value || said.length < SHORTEST_WORDS) return false;
  return said.includes(value) || value.includes(said);
}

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
    if (given && (holdsValue(piece.text, given) || named)) {
      this.row = rowOf(given) ?? this.row;
      return piece;
    }
    const number = this.choose((object) => holdsValue(piece.text, object));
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
