// Which stored objects a query could match, as a condition SQLite can check.
//
// Finding something in a large folder used to read every object it holds and
// keep them, only to pass over nearly all of them. SQLite checks this
// condition where the text is stored, and only what it picks is read. It may
// pick an object that does not match, never leave out one that does: search
// and name resolution then judge the picked ones as they judge a whole folder
// (test/possible-matches.test.js compares the two).

import { slug } from './names.js';

// Shorter pieces of a name are in too many objects to be worth looking for.
const SHORTEST_PIECE = 3;
// Each term is another look through every object's text.
const MOST_TERMS = 16;
// What names are given besides what is stored (`dependencyName`): "nitrogen-row-3",
// "yield-summary", "sheet-a-101", and an object written as text.
const GIVEN_WORDS = ['row', 'summary', 'sheet', 'object'];
// Every object key begins with a file's id, so only an id can be one.
const OBJECT_ID = /[0-9a-f]{8}-[0-9a-f]{4}-/i;

/** A LIKE pattern for text holding `piece` in any case. İ and the Kelvin sign become i and k in lower case. */
const holding = (piece) => `%${piece.replace(/[ik]/g, '_')}%`;

/**
 * `{ condition, parameters }` over a version row `v`, or null when a query is
 * too short, too long or too plain to narrow a folder by.
 */
export function possibleMatches(query) {
  const terms = [...new Set(query.toLowerCase().match(/[a-z0-9]+/g) ?? [])];
  if (terms.length > MOST_TERMS || OBJECT_ID.test(query)) return null;
  // A name, value or identifier that is or begins with the query holds each
  // piece of it, and so does a name with the query inside.
  const piece = slug(query).split('-')
    .filter((each) => each.length >= SHORTEST_PIECE && /[a-z]/.test(each) && !GIVEN_WORDS.some((word) => word.includes(each)))
    .sort((left, right) => right.length - left.length)[0];
  if (!piece) return null;
  // Search text is stored in lower case, with the label, value and path in it.
  const conditions = [];
  const parameters = [];
  for (const text of new Set([piece, ...terms])) {
    if (text !== piece && text.includes(piece)) continue;
    // A short term counts only as a whole word or its plural (`termMatcher`),
    // and "of" is inside a great many longer ones.
    const wholeWord = text !== piece && text.length < 4;
    conditions.push(wholeWord ? `(instr(v.search_text, ?) AND (${['', 's', 'es'].map((ending) => (
      `' ' || v.search_text || ' ' GLOB '*[^a-z0-9]${text}${ending}[^a-z0-9]*'`)).join(' OR ')}))`
      : 'instr(v.search_text, ?)');
    parameters.push(text);
  }
  for (const column of ['v.metadata_json', 'v.anchor_json', 'v.label']) {
    conditions.push(`${column} LIKE ?`);
    parameters.push(holding(piece));
  }
  // A whole PDF is also searched by its text, which is kept apart from its row.
  conditions.push(`(v.path LIKE '%.pdf' AND NOT instr(v.metadata_json, '"componentType":"PDF_EXCERPT"'))`);
  return { condition: `(${conditions.join(' OR ')})`, parameters };
}
