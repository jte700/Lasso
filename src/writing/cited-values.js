// Whether a writer's words say what a value it was shown is. The writer's
// own mark is trusted when its words say the cell's value in any common form:
// "CAD 17,300" or "(17,300)" for -17300, "12.5%" for 0.125, "CAD 1.16 million"
// for 1159750, "September 17" for 2026-09-17, "no difference" for 0, or the
// cell's words with small words added ("agrees with the trial balance") or
// put another way ("due within a week"). Moving a phrase to another value, or
// citing an unmarked one, asks for the value itself.

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
export const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const MONTH_FIRST = new RegExp(`\\b${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi');
const DAY_FIRST = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH}\\.?,?\\s+(\\d{4})\\b`, 'gi');
const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
// A month and day written without the year ("due September 17").
const MONTH_DAY = new RegExp(`\\b${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'gi');
const DAY_MONTH = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b`, 'gi');
// A figure stands alone: not part of a word, a code like BILL-1160, or a date. A minus sign before it is its own.
const FIGURE = /(?<![\w.])(?<!\w[-–])[-−]?\d(?:[\d,]*\d)?(?:\.\d+)?(?![\w-])/g;
// A figure as words may give it: its sign, a percent sign, or a scale ("1.16 million").
const NUMBER = /(?<![\w.])(?<!\w[-–])([-−]?)(\d(?:[\d,]*\d)?(?:\.(\d+))?)(?:\s*(%)|\s*(thousand|million|billion|bn|k|m|b)\b|(?![\w-]))/gi;
const SCALES = { thousand: 1e3, k: 1e3, million: 1e6, m: 1e6, billion: 1e9, bn: 1e9, b: 1e9 };
// Words that say a value is nothing.
const NOTHING = /\b(?:zero|nil|none|no|nothing)\b/i;
// Words too common to say which value is meant.
const SMALL_WORDS = new Set(['a', 'an', 'the', 'of', 'and', 'or', 'to', 'with', 'is', 'are', 'was', 'were', 'be', 'been', 'as', 'at',
  'on', 'in', 'for', 'by', 'it', 'its', 'this', 'that']);
// Figures shorter than this, written without a comma, are too common to cite on sight ("3 bills").
export const SHORTEST_FIGURE = 3;
// Cited words shorter than this are not looked for inside a value or passage.
export const SHORTEST_WORDS = 3;
const SAME = 1e-9;

export const plain = (text) => String(text ?? '').toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/\s+/g, ' ').trim();

const isoDate = (year, month, day) => {
  const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return Number(month) >= 1 && Number(month) <= 12 && Number(day) >= 1 && Number(day) <= 31 ? date : null;
};
const monthNumber = (name) => MONTHS.findIndex((month) => month.startsWith(name.toLowerCase().slice(0, 3))) + 1;
const isDateKey = (key) => /^\d{4}-\d{2}-\d{2}$/.test(key);
const figureKey = (text) => {
  const negative = /^[-−]/.test(text);
  const [whole, fraction = ''] = text.replace(/^[-−]/, '').replace(/,/g, '').split('.');
  const trimmed = fraction.replace(/0+$/, '');
  const key = `${whole.replace(/^0+(?=\d)/, '')}${trimmed ? `.${trimmed}` : ''}`;
  return negative && key !== '0' ? `-${key}` : key;
};
const overlaps = (found, start, end) => found.some((other) => start < other.end && other.start < end);

/**
 * The figures and dates in `text`: where each is, and a key the same figure
 * or date written another way shares. Figures with fewer than `shortest`
 * digits and no comma are left out.
 */
export function valuesIn(text, { shortest = SHORTEST_FIGURE } = {}) {
  const found = [];
  const add = (start, end, key) => {
    if (key && !overlaps(found, start, end)) found.push({ start, end, key });
  };
  for (const match of text.matchAll(MONTH_FIRST)) add(match.index, match.index + match[0].length, isoDate(match[3], monthNumber(match[1]), match[2]));
  for (const match of text.matchAll(DAY_FIRST)) add(match.index, match.index + match[0].length, isoDate(match[3], monthNumber(match[2]), match[1]));
  for (const match of text.matchAll(ISO_DATE)) add(match.index, match.index + match[0].length, isoDate(match[1], match[2], match[3]));
  for (const match of text.matchAll(FIGURE)) {
    const digits = match[0].replace(/\D/g, '').length;
    if (digits >= shortest || match[0].includes(',')) add(match.index, match.index + match[0].length, figureKey(match[0]));
  }
  return found.sort((left, right) => left.start - right.start);
}

/** What a value is: a number, a date, or words. */
export function readValue(text) {
  const value = String(text ?? '').trim();
  const values = valuesIn(value, { shortest: 1 });
  // Only a currency or percent sign may stand beside a single figure or date.
  const rest = values.length === 1 ? `${value.slice(0, values[0].start)}${value.slice(values[0].end)}`.replace(/\b[A-Z]{3}\b|[$€£%\s()]/g, '') : null;
  if (rest === '') {
    const { key } = values[0];
    if (isDateKey(key)) return { kind: 'date', key };
    const negative = /^\(.*\)$/.test(value) && !key.startsWith('-');
    return { kind: 'number', key: negative ? `-${key}` : key, number: (negative ? -1 : 1) * Number(key) };
  }
  return value ? { kind: 'words', text: value } : null;
}

/** The numbers written in `text`, dates aside, each with how many decimals it was given and any scale. */
function numbersIn(text) {
  const dates = valuesIn(text).filter((value) => isDateKey(value.key));
  return [...text.matchAll(NUMBER)].filter((match) => !overlaps(dates, match.index, match.index + match[0].length)).map((match) => {
    const [, sign, digits, fraction = '', percent, scale] = match;
    return { number: (sign ? -1 : 1) * Number(digits.replace(/,/g, '')), decimals: fraction.length,
      percent: Boolean(percent), scale: scale ? SCALES[scale.toLowerCase()] : 1 };
  });
}

const same = (left, right) => Math.abs(left - right) <= SAME * Math.max(1, Math.abs(right));
const rounded = (number, decimals) => Math.round(number * 10 ** decimals) / 10 ** decimals;

function saysNumber(words, number, loose) {
  const numbers = numbersIn(words);
  // "No difference" says nothing is left, when the words give no figure of their own.
  if (loose && number === 0 && !numbers.length && NOTHING.test(words)) return true;
  return numbers.some((written) => {
    const candidates = [written.number * written.scale, ...(written.percent ? [written.number / 100] : [])];
    if (candidates.some((candidate) => same(candidate, number))) return true;
    if (!loose) return false;
    // The writer's own mark: a sign dropped or put in brackets, or a figure rounded to its scale.
    if (candidates.some((candidate) => same(Math.abs(candidate), Math.abs(number)))) return true;
    return written.scale > 1 && same(rounded(Math.abs(number) / written.scale, written.decimals), Math.abs(written.number));
  });
}

function saysDate(words, key, loose) {
  if (valuesIn(words).some((value) => value.key === key)) return true;
  if (!loose) return false;
  const [, month, day] = key.split('-').map(Number);
  const monthFirst = [...words.matchAll(MONTH_DAY)].some((match) => monthNumber(match[1]) === month && Number(match[2]) === day);
  return monthFirst || [...words.matchAll(DAY_MONTH)].some((match) => monthNumber(match[2]) === month && Number(match[1]) === day);
}

const contentWords = (text) => (plain(text).match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => !SMALL_WORDS.has(word));

function saysWords(words, value, loose) {
  const said = plain(words);
  const held = plain(value);
  if (said.length >= SHORTEST_WORDS && (said.includes(held) || held.includes(said))) return true;
  if (!loose) return false;
  // The cell's words with small words added, or at least half of them said.
  const needed = contentWords(value);
  const written = new Set(contentWords(words));
  const shared = needed.filter((word) => written.has(word)).length;
  return shared > 0 && shared * 2 >= needed.length;
}

/**
 * Whether `words` say what `object`'s value is. `loose` is for the source the
 * writer itself gave the words, which may say its value in other words.
 */
export function says(words, object, { loose = false } = {}) {
  const value = readValue(object?.valueText);
  if (!value) return false;
  if (value.kind === 'number') return saysNumber(words, value.number, loose);
  if (value.kind === 'date') return saysDate(words, value.key, loose);
  return saysWords(words, value.text, loose);
}

/** Whether every date in `words`, and there is one, is in `object`'s label, as a column heading may hold one ("Status as of 2026-10-11"). */
export function labelHoldsDates(words, object) {
  const dates = valuesIn(words).filter((value) => isDateKey(value.key)).map((value) => value.key);
  if (!dates.length) return false;
  const held = new Set(valuesIn(String(object?.label ?? '')).map((value) => value.key));
  return dates.every((date) => held.has(date));
}

/** The key of a value that is a single figure or date ("22000", "CAD 22,000", "2026-08-18"); null for words. */
export function valueKey(object) {
  const value = readValue(object?.valueText);
  return value && value.kind !== 'words' ? value.key : null;
}
