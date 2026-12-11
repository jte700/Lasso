// The shell's peek panel, after an editor's Peek References: under the
// prompt box, between two rules in Lasso's blue, the highlighted
// suggestion's source on the left (its table rows with the cited cell
// marked, or the lines it cites with the typed words marked) and on the
// right the suggestions grouped by file, each file with its count. It
// stands in for the Mac app's suggestion card while the person types here.
//
// Drawn from segments, each painted on its own, so a marked word inside the
// highlighted row keeps the row's background on both sides of it.

import path from 'node:path';
import { PALETTE, width } from './style.js';

/** Rows between the header and the bottom rule. */
export const PEEK_BODY_ROWS = 6;
const LIST_MIN = 28;
const LIST_MAX = 46;
const SPLIT_FROM = 72;
const CELL_MAX = 18;
const COLORS = Object.freeze({
  rule: PALETTE.accent,
  selected: '#1f3a57',
  citedRow: '#1b2836',
  mark: PALETTE.yellow,
  match: '#f5a77f',
  ink: PALETTE.pale,
  dim: PALETTE.grey,
  faint: PALETTE.faint,
  badge: '#2c3036',
});

/**
 * Suggestions put in the order the panel lists them: grouped by file, the
 * files in the order of their best suggestion. ↑ and ↓ follow this order.
 */
export function groupedSuggestions(items) {
  const groups = new Map();
  for (const item of items) {
    const key = `${item.folder}\u0000${item.path}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.values()].flat();
}

/**
 * The panel's lines. `peek` is { items, index, preview } with items already
 * grouped; `pointer` is the column under the typed words, where the top rule
 * points up at them.
 */
export function peekLines(peek, { paint, columns, pointer = null }) {
  const items = peek.items ?? [];
  if (!items.length) return [];
  const chosen = items[Math.min(peek.index ?? 0, items.length - 1)];
  const draw = painter(paint);
  const lines = [];

  // The top rule, pointing up at the words the suggestions answer.
  const rule = '─'.repeat(columns);
  const at = Number.isInteger(pointer) ? Math.max(1, Math.min(columns - 2, pointer)) : null;
  lines.push(draw([{ text: at == null ? rule : `${rule.slice(0, at)}▲${rule.slice(at + 1)}`, fg: COLORS.rule }]));

  // The header: the chosen suggestion's file, its folder, and how many there are.
  const file = path.posix.basename(chosen.path || '') || chosen.folder || 'Lasso';
  const where = [chosen.folder, path.posix.dirname(chosen.path || '.')].filter((part) => part && part !== '.').join('/');
  const sheet = peek.preview?.kind === 'table' && peek.preview.sheet ? ` · ${peek.preview.sheet}` : '';
  const close = 'esc ✕ ';
  const head = [
    { text: ' ' },
    { text: file, fg: COLORS.ink, bold: true },
    { text: where || sheet ? ` /${where}${sheet}` : '', fg: COLORS.dim },
    { text: ' – ', fg: COLORS.faint },
    { text: `Suggestions (${items.length})`, fg: COLORS.ink },
  ];
  lines.push(draw(head, columns - width(close) - 1) + draw([{ text: ' ' }]) + draw([{ text: close, fg: COLORS.faint }]));

  const split = columns >= SPLIT_FROM;
  const listWidth = split ? Math.max(LIST_MIN, Math.min(LIST_MAX, Math.round(columns * 0.38))) : columns;
  const previewWidth = split ? columns - listWidth - 1 : 0;
  const list = listRows(items, peek.index ?? 0, listWidth);
  const preview = split ? previewRows(peek.preview, chosen, previewWidth) : [];
  // Without room for the preview the list alone is drawn, no taller than it is.
  const bodyRows = split ? PEEK_BODY_ROWS : Math.min(PEEK_BODY_ROWS, list.length);
  for (let row = 0; row < bodyRows; row += 1) {
    const right = list[row] ?? { segments: [] };
    if (!split) { lines.push(draw(right.segments, listWidth, right.bg)); continue; }
    const left = preview[row] ?? { segments: [] };
    lines.push(draw(left.segments, previewWidth, left.bg) + draw([{ text: '│', fg: COLORS.faint }]) + draw(right.segments, listWidth, right.bg));
  }

  lines.push(draw([{ text: rule, fg: COLORS.rule }]));
  lines.push(draw([{ text: '  tab inserts · ↑↓ choose · esc closes · enter runs the line', fg: COLORS.faint }]));
  return lines;
}

// ── the list ──────────────────────────────────────────────────────────────

function listRows(items, index, columns) {
  const rows = [];
  let chosenRow = 0;
  let group = null;
  items.forEach((item, position) => {
    const key = `${item.folder}\u0000${item.path}`;
    if (key !== group) {
      group = key;
      const count = items.filter((other) => `${other.folder}\u0000${other.path}` === key).length;
      const badge = ` ${count} `;
      const name = path.posix.basename(item.path || '') || item.folder || 'Source';
      rows.push({ segments: fit([{ text: ' ⌄ ', fg: COLORS.dim }, { text: name, fg: COLORS.ink }], columns - width(badge) - 1)
        .concat([{ text: ' ' }, { text: badge, fg: COLORS.ink, bg: COLORS.badge }]), align: 'badge' });
    }
    const selected = position === index;
    if (selected) chosenRow = rows.length;
    const words = markWords(item);
    const label = marked(item.label, words, { fg: COLORS.ink, bold: selected }, { bg: COLORS.match, fg: PALETTE.ink });
    const detail = item.detail && item.detail !== item.label ? marked(`  ${item.detail}`, words, { fg: COLORS.dim }, { fg: COLORS.match }) : [];
    rows.push({ segments: fit([{ text: selected ? '  › ' : '    ', fg: PALETTE.accent }, ...label, ...detail], columns),
      bg: selected ? COLORS.selected : null });
  });
  // Scroll so the chosen row shows, with its file's row above it where it fits.
  const start = Math.max(0, Math.min(chosenRow - PEEK_BODY_ROWS + 2, rows.length - PEEK_BODY_ROWS));
  return rows.slice(start, start + PEEK_BODY_ROWS).map((row) => alignBadge(row, columns));
}

/** A file row's count sits at the right edge. */
function alignBadge(row, columns) {
  if (row.align !== 'badge') return row;
  const badge = row.segments.slice(-2);
  const name = row.segments.slice(0, -2);
  const room = columns - width(name.map((segment) => segment.text).join('')) - width(badge.map((segment) => segment.text).join(''));
  return { ...row, segments: [...name, { text: ' '.repeat(Math.max(0, room)) }, ...badge] };
}

// ── the preview ───────────────────────────────────────────────────────────

function previewRows(preview, chosen, columns) {
  if (!preview) {
    const words = markWords(chosen);
    const text = chosen.passage ?? chosen.detail ?? chosen.label ?? '';
    return wrapped(text, columns - 2).slice(0, PEEK_BODY_ROWS)
      .map((line) => ({ segments: [{ text: ' ' }, ...marked(line, words, { fg: COLORS.ink }, { bg: COLORS.mark, fg: PALETTE.ink })] }));
  }
  if (preview.kind === 'table') return tableRows(preview, columns);
  return textRows(preview, chosen, columns);
}

function tableRows(preview, columns) {
  const cells = (row) => row.cells ?? [];
  const count = Math.max(preview.headers.length, ...preview.rows.map((row) => cells(row).length));
  const citedColumns = new Set(preview.citedHeaders ?? []);
  preview.rows.forEach((row) => cells(row).forEach((cell, column) => { if (cell.cited) citedColumns.add(column); }));
  const columnWidth = (column) => Math.min(CELL_MAX, Math.max(1, width(preview.headers[column] ?? ''),
    ...preview.rows.map((row) => width(cells(row)[column]?.value ?? ''))));
  const gutter = Math.max(3, ...preview.rows.map((row) => String(row.number ?? '').length)) + 1;
  const room = columns - gutter - 1;

  // The cited column first, then the row's first (its name), then neighbours outward.
  const first = citedColumns.size ? Math.min(...citedColumns) : 0;
  const order = [first, 0];
  for (let step = 1; step < count; step += 1) order.push(first + step, first - step);
  const chosen = [];
  let used = 0;
  for (const column of order) {
    if (column < 0 || column >= count || chosen.includes(column)) continue;
    const needed = columnWidth(column) + 2;
    if (used + needed > room && chosen.length) continue;
    chosen.push(column);
    used += needed;
  }
  chosen.sort((a, b) => a - b);

  const cell = (text, column) => {
    const size = columnWidth(column);
    const clipped = width(text) > size ? `${[...text].slice(0, size - 1).join('')}…` : text;
    return clipped + ' '.repeat(Math.max(0, size - width(clipped)));
  };
  const out = [{ segments: [{ text: ' '.repeat(gutter + 1) },
    ...chosen.flatMap((column) => [(preview.citedHeaders ?? []).includes(column)
      ? { text: cell(preview.headers[column] ?? '', column), bg: COLORS.mark, fg: PALETTE.ink, bold: true }
      : { text: cell(preview.headers[column] ?? '', column), fg: COLORS.dim, bold: true }, { text: '  ' }])] }];
  const citedRow = Math.max(0, preview.rows.findIndex((row) => cells(row).some((entry) => entry.cited)));
  const start = Math.max(0, Math.min(citedRow - 2, preview.rows.length - (PEEK_BODY_ROWS - 1)));
  for (const row of preview.rows.slice(start, start + PEEK_BODY_ROWS - 1)) {
    const holds = cells(row).some((entry) => entry.cited);
    out.push({ bg: holds ? COLORS.citedRow : null, segments: [{ text: `${String(row.number ?? '').padStart(gutter - 1)}  `, fg: COLORS.faint },
      ...chosen.flatMap((column) => {
        const entry = cells(row)[column] ?? { value: '' };
        const text = cell(entry.value ?? '', column);
        return [entry.cited ? { text, bg: COLORS.mark, fg: PALETTE.ink } : { text, fg: holds ? COLORS.ink : COLORS.dim }, { text: '  ' }];
      })] });
  }
  return out;
}

function textRows(preview, chosen, columns) {
  const words = markWords(chosen);
  const rows = [];
  let firstCited = -1;
  for (const line of preview.lines ?? []) {
    const pieces = line.text.trim() ? wrapped(line.text, columns - 2) : [''];
    if (line.cited && firstCited < 0) firstCited = rows.length;
    for (const piece of pieces) rows.push({ text: piece, cited: line.cited });
  }
  const start = Math.max(0, Math.min(firstCited - 1, rows.length - PEEK_BODY_ROWS));
  return rows.slice(start, start + PEEK_BODY_ROWS).map((row) => ({
    bg: row.cited ? COLORS.citedRow : null,
    segments: [{ text: ' ' }, ...(row.cited
      ? marked(row.text, words, { fg: COLORS.ink }, { bg: COLORS.mark, fg: PALETTE.ink })
      : [{ text: row.text, fg: COLORS.dim }])],
  }));
}

// ── painting ──────────────────────────────────────────────────────────────

/** Words to mark: those the suggestion matched, and its own words. */
function markWords(item) {
  const words = [...(item.matchedWords ?? [])];
  return [...new Set(words.map((word) => String(word).toLowerCase()).filter((word) => word.length > 1))];
}

/** Text cut into segments, the given words (whole or begun) painted as `mark`. */
function marked(text, words, base, mark) {
  const source = String(text ?? '');
  if (!words.length) return [{ text: source, ...base }];
  const escaped = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`(${escaped.join('|')})`, 'gi');
  const out = [];
  let last = 0;
  for (const match of source.matchAll(pattern)) {
    if (match.index > last) out.push({ text: source.slice(last, match.index), ...base });
    out.push({ text: match[0], ...base, ...mark });
    last = match.index + match[0].length;
  }
  if (last < source.length) out.push({ text: source.slice(last), ...base });
  return out;
}

/** Segments cut to `columns`, the last cut one ending in an ellipsis. */
function fit(segments, columns) {
  const out = [];
  let used = 0;
  for (const segment of segments) {
    const size = width(segment.text);
    if (used + size <= columns) { out.push(segment); used += size; continue; }
    const room = columns - used - 1;
    let text = '';
    for (const char of segment.text) {
      if (width(text + char) > room) break;
      text += char;
    }
    if (room >= 0) out.push({ ...segment, text: `${text}…` });
    break;
  }
  return out;
}

/** Words wrapped to lines of at most `columns`, a word longer than a line cut. */
function wrapped(text, columns) {
  const lines = [];
  let line = '';
  for (const word of String(text ?? '').replace(/\s+/g, ' ').trim().split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (width(next) <= columns) { line = next; continue; }
    if (line) lines.push(line);
    line = width(word) > columns ? `${[...word].slice(0, columns - 1).join('')}…` : word;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Paints segments one by one, each opening and closing its own colours, and
 * pads to `columns` with the row's background, so the highlighted row runs
 * the pane's width.
 */
function painter(paint) {
  return (segments, columns = null, background = null) => {
    let used = 0;
    let out = '';
    for (const segment of fit(segments, columns ?? Infinity)) {
      used += width(segment.text);
      out += one(paint, segment.text, segment.fg, segment.bg ?? background, segment.bold);
    }
    if (columns != null && used < columns) out += one(paint, ' '.repeat(columns - used), null, background, false);
    return out;
  };
}

function one(paint, text, fg, bg, bold) {
  if (!text) return '';
  if (!paint.on) return text;
  const painted = fg || bg ? paint.pair(fg ?? null, bg ?? null)(text) : text;
  return bold ? paint.bold(painted) : painted;
}
