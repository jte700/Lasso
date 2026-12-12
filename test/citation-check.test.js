import test from 'node:test';
import assert from 'node:assert/strict';
import { CitationCheck } from '../src/writing/citation-check.js';

// What the writer was shown for BILL-1160, numbered as Lasso numbered it.
const cell = (id, rowKey, rowIndex, column, valueText) => ({ id, path: 'Accounts-Payable.csv', objectType: 'DATASET_VALUE',
  label: `${rowKey} · ${column}`, valueText, anchor: { kind: 'table-cell', rowKey, rowIndex, column, sheet: null } });
const shown = [
  cell('invoice', 'Maple Paper Distribution', 1, 'Invoice', 'BILL-1160'),
  cell('other-invoice', 'Harbour Office Furniture', 2, 'Invoice', 'BILL-1174'),
  cell('issued', 'Maple Paper Distribution', 1, 'Invoice Date', '2026-08-18'),
  cell('due', 'Maple Paper Distribution', 1, 'Due Date', '2026-09-17'),
  cell('owed', 'Maple Paper Distribution', 1, 'Outstanding CAD', '22000'),
  cell('status', 'Maple Paper Distribution', 1, 'Status as of 2026-10-11', 'Overdue'),
  cell('other-owed', 'Harbour Office Furniture', 2, 'Outstanding CAD', '18400'),
  cell('other-due', 'Harbour Office Furniture', 2, 'Due Date', '2026-10-12'),
  cell('third-owed', 'Cedar Packaging', 3, 'Outstanding CAD', '18400'),
  { id: 'terms', path: 'Terms.md', objectType: 'DOCUMENT', label: 'Payment terms', anchor: { kind: 'text-excerpt' },
    valueText: 'Invoices are paid within 30 days of the due date unless the vendor agrees otherwise.' },
];
const check = () => new CitationCheck({ numbered: shown });
const numberOf = (id) => shown.findIndex((object) => object.id === id) + 1;

/** The whole answer read through the check: its pieces, cited ones as "words=id". */
function read(pieces, { deltas = false } = {}) {
  const checker = check();
  const out = [];
  for (const piece of pieces) {
    if (deltas && piece.source === undefined) for (const letter of piece.text) out.push(...checker.push([{ text: letter }]));
    else out.push(...checker.push([piece]));
  }
  out.push(...checker.end());
  return out.filter((piece) => piece.source !== undefined).map((piece) => `${piece.text}=${shown[piece.source - 1].id}`);
}

test('a cited phrase that holds its source\'s value keeps its source, however the value is written', () => {
  assert.deepEqual(read([{ text: 'It has ' }, { text: 'CAD 22,000 outstanding', source: numberOf('owed') },
    { text: ' and is ' }, { text: 'overdue as of October 11, 2026', source: numberOf('status') }, { text: '.' }]),
  ['CAD 22,000 outstanding=owed', 'overdue as of October 11, 2026=status']);
});

test('a cited phrase given the wrong number moves to the value it holds', () => {
  assert.deepEqual(read([{ text: 'It was dated ' }, { text: 'August 18, 2026', source: numberOf('invoice') },
    { text: ' and due ' }, { text: 'September 17, 2026', source: numberOf('invoice') }, { text: '.' }]),
  ['August 18, 2026=issued', 'September 17, 2026=due']);
});

test('a cited phrase that names its row stays with the cell it was given', () => {
  assert.deepEqual(read([{ text: 'BILL-1160 is from ' }, { text: 'Maple Paper Distribution', source: numberOf('invoice') }, { text: '.' }]),
    ['Maple Paper Distribution=invoice']);
});

test('a cited phrase from a passage keeps the passage that says it', () => {
  assert.deepEqual(read([{ text: 'Bills are paid ' }, { text: 'within 30 days of the due date', source: numberOf('terms') }, { text: '.' }]),
    ['within 30 days of the due date=terms']);
});

test('figures and dates the writer was shown but did not cite are cited to the one cell that holds them', () => {
  assert.deepEqual(read([{ text: 'BILL-1160 has CAD 22,000 outstanding. It was issued on August 18, 2026 and was due 2026-09-17.\n' }]),
    ['22,000=owed', 'August 18, 2026=issued', '2026-09-17=due']);
});

test('an uncited figure cut across many deltas is still found', () => {
  assert.deepEqual(read([{ text: 'The balance is CAD 22,000. It was due on September 17, 2026.' }], { deltas: true }),
    ['22,000=owed', 'September 17, 2026=due']);
});

test('a figure two rows hold is cited to the row the answer is about, and left alone when it names none', () => {
  assert.deepEqual(read([{ text: 'Harbour is due ' }, { text: 'October 12, 2026', source: numberOf('other-due') },
    { text: ' with 18,400 outstanding.' }]), ['October 12, 2026=other-due', '18,400=other-owed']);
  assert.deepEqual(read([{ text: 'Two bills have 18,400 outstanding.' }]), []);
});

test('words and small numbers that no shown value holds are not cited', () => {
  assert.deepEqual(read([{ text: 'Please pay the 3 overdue bills by Friday, 2026 is nearly over, and 99,999 is not owed.' }]), []);
});

test('words with no figure or date in reach go to the document at once, and a figure arriving is held until it is whole', () => {
  const checker = check();
  assert.deepEqual(checker.push([{ text: 'Starting' }]), [{ text: 'Starting' }]);
  assert.deepEqual(checker.push([{ text: ' now. The balance is CAD 22,0' }]), [{ text: ' now. The balance is CAD ' }]);
  assert.deepEqual(checker.push([{ text: '00' }]), []);
  const rest = [...checker.push([{ text: ', due on Aug' }]), ...checker.push([{ text: 'ust 18, 2026' }]), ...checker.end()];
  assert.deepEqual(rest, [{ text: '22,000', source: numberOf('owed') }, { text: ', due on ' },
    { text: 'August 18, 2026', source: numberOf('issued') }]);
});

// What the writer was shown from a month-end close, numbered as Lasso numbered it.
const close = [
  cell('difference', 'Unreconciled difference', 1, 'Amount', '0'),
  cell('payments', 'Outstanding supplier payments', 2, 'Amount', '-17300'),
  cell('maple-status', 'Maple Paper Distribution', 3, 'Status as of 2026-10-11', 'Overdue'),
  cell('agrees', 'TOTAL', 4, 'Status as of 2026-10-11', 'Agrees with trial balance'),
  cell('harbour-status', 'Harbour Office Furniture', 5, 'Status as of 2026-10-11', 'Due within seven days'),
  cell('margin', 'Gross margin', 6, 'Rate', '0.125'),
  cell('trial-total', 'Trial balance', 7, 'Total CAD', '1159750'),
  cell('maple-due', 'Maple Paper Distribution', 3, 'Due Date', '2026-09-17'),
  cell('maple-owed', 'Maple Paper Distribution', 3, 'Outstanding CAD', '22000'),
];
/** One cited phrase read through the check against the close: the id it is linked to, or null. */
function linked(words, id) {
  const checker = new CitationCheck({ numbered: close });
  const out = [...checker.push([{ text: words, source: close.findIndex((object) => object.id === id) + 1 }]), ...checker.end()];
  const cited = out.find((piece) => piece.source !== undefined);
  return cited ? close[cited.source - 1].id : null;
}

test('a cited zero or negative figure keeps its cell, however it is written', () => {
  assert.equal(linked('0', 'difference'), 'difference');
  assert.equal(linked('no unreconciled difference', 'difference'), 'difference');
  assert.equal(linked('no change from 22,000', 'difference'), 'maple-owed');
  assert.equal(linked('-17,300', 'payments'), 'payments');
  assert.equal(linked('(17,300)', 'payments'), 'payments');
  assert.equal(linked('CAD 17,300', 'payments'), 'payments');
});

test('a short value is never found inside a longer figure or date', () => {
  assert.equal(linked('-17,300', 'maple-owed'), 'payments');
  assert.equal(linked('October 11, 2026', 'maple-owed'), null);
});

test('a date its cell\'s column heading holds stays with that cell', () => {
  assert.equal(linked('October 11, 2026', 'maple-status'), 'maple-status');
  assert.equal(linked('2026-10-11', 'agrees'), 'agrees');
});

test('cited words that say the cell\'s words with small words added or put another way keep the cell', () => {
  assert.equal(linked('agrees with the trial balance', 'agrees'), 'agrees');
  assert.equal(linked('due within a week', 'harbour-status'), 'harbour-status');
  assert.equal(linked('not yet due', 'harbour-status'), null);
});

test('a percent, a rounded figure in millions and a date without its year keep their cell', () => {
  assert.equal(linked('12.5%', 'margin'), 'margin');
  assert.equal(linked('CAD 1.16 million', 'trial-total'), 'trial-total');
  assert.equal(linked('CAD 1.2 million', 'trial-total'), 'trial-total');
  assert.equal(linked('September 17', 'maple-due'), 'maple-due');
  assert.equal(linked('CAD 1.3 million', 'trial-total'), null);
  assert.equal(linked('September 18', 'maple-due'), null);
});
