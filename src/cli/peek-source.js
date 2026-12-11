// What the shell's peek panel shows: the suggestions Lasso's card would make
// for the words on the prompt (the same `predict` the Mac app asks), and a
// small preview of the highlighted one's source: the table rows around its
// cell, or the lines it cites. Answered in the CLI's backend, so the panel
// works with the Mac app closed; only plain data crosses to the shell.

import path from 'node:path';
import { ObjectShareService } from '../sharing/object-share.js';
import { buildInspectorPreview, buildSharePreview, isTextPreviewPath } from '../sharing/share-preview.js';

/** At most this many suggestions are listed. */
export const PEEK_LIMIT = 12;
const CELL_CHARACTERS = 48;
const PREVIEW_ROWS = 7;
const PREVIEW_LINES = 40;

const NAME_CLAIMS = new Set(['ENTITY', 'STUDY_VARIABLE', 'LITERATURE', 'TABLE_REFERENCE', 'FIGURE']);
const LABEL_FIRST = new Set(['ENTITY', 'DATASET_REFERENCE', 'FIGURE', 'TABLE_REFERENCE', 'METHOD']);

/**
 * The suggestions for `text` with the caret at its end, best first. Each is
 * { id, insert, start, end, label, detail, path, folder, matchedWords, source }
 * where `start`..`end` is the typed span the insert writes over and `source`
 * names the indexed object for its preview.
 */
export async function peekSuggestions(workspace, text) {
  const typed = String(text ?? '');
  if (!typed.trim()) return [];
  const prediction = await workspace.predict({ text: typed, cursor: typed.length });
  return suggestionsFrom(prediction, typed);
}

/** The prediction's suggestions in the card's order, one per source and insert. */
export function suggestionsFrom(prediction, typed) {
  const end = typed.length;
  const found = [];
  const add = (entry, candidate, fields) => {
    if (!fields.insert || !fields.insert.trim()) return;
    if (!(fields.start >= 0 && fields.end >= fields.start && fields.end <= end)) return;
    found.push({
      id: `${candidate?.id ?? fields.insert}|${fields.insert}`,
      label: fields.insert.trim(),
      detail: '',
      path: candidate?.path ?? '',
      folder: candidate?.projectName ?? entry?.projectName ?? '',
      matchedWords: entry?.matchedWords ?? [],
      rank: Number.isInteger(entry?.rankOrder) ? entry.rankOrder : Number.MAX_SAFE_INTEGER,
      source: candidate?.id ? { objectId: candidate.id, versionId: candidate.versionId ?? null, snapshotId: candidate.snapshotId ?? null,
        valueText: candidate.valueText ?? null, label: candidate.label ?? null } : null,
      ...fields,
    });
  };

  const completion = prediction?.completion;
  if (completion?.insertText) {
    const candidate = completion.dependencyCandidate ?? null;
    add(completion, candidate ?? { path: completion.source?.path }, { insert: completion.insertText, start: end, end, detail: 'sentence',
      passage: completion.sourceSentence ?? null });
  }
  for (const group of ['workspaceCompletions', 'sourceCompletions']) {
    for (const entry of prediction?.[group] ?? []) {
      const candidate = entry.dependencyCandidate ?? {};
      const insert = entry.replacementText ?? entry.insertText ?? '';
      const start = Number.isInteger(entry.claimStart) ? entry.claimStart : end;
      const stop = Number.isInteger(entry.claimEnd) ? entry.claimEnd : end;
      add(entry, candidate, { insert, start, end: stop,
        detail: entry.detail ?? candidate.valueText ?? entry.category ?? '', passage: entry.sourceSentence ?? null });
    }
  }
  for (const claim of prediction?.claims ?? []) {
    const replacesName = NAME_CLAIMS.has(claim.type) && claim.partial === true;
    for (const candidate of claim.candidates ?? []) {
      const value = candidate.valueText ?? candidate.displayValue ?? null;
      const insert = insertionText(claim.type, candidate.label ?? '', value, candidate.completionText ?? null);
      add(claim, candidate, {
        insert,
        start: replacesName && Number.isInteger(claim.start) ? claim.start : end,
        end: replacesName && Number.isInteger(claim.end) ? claim.end : end,
        detail: candidate.detail ?? value ?? candidate.objectType ?? '',
        label: insert.trim(),
        matchedWords: candidate.matchedWords ?? [],
        rank: Number.isInteger(candidate.rankOrder) ? candidate.rankOrder : Number.MAX_SAFE_INTEGER,
      });
    }
  }

  const seen = new Set();
  return found
    .map((item, order) => ({ item, order }))
    .sort((a, b) => a.item.rank - b.item.rank || a.order - b.order)
    .map(({ item }) => item)
    .filter((item) => !seen.has(item.id) && seen.add(item.id))
    .slice(0, PEEK_LIMIT)
    .map(({ rank, ...item }) => item);
}

/** What accepting a claim's candidate writes, as the card's AssistSuggestionSemantics.insertionText decides it. */
function insertionText(type, label, value, completionText) {
  if (type === 'QUOTED_PHRASE') return completionText ?? '';
  if ((type === 'STUDY_VARIABLE' || type === 'ENTITY') && completionText?.trim()) return completionText;
  if (type === 'STUDY_VARIABLE') return label;
  if (LABEL_FIRST.has(type) && label) return label;
  return value ?? label;
}

/**
 * The highlighted suggestion's source, small enough to draw beside the list:
 * { kind: 'table', sheet, headers, rows: [{ number, cells: [{ value, cited }] }] }
 * or { kind: 'lines', location, lines: [{ text, cited }] }. Null when the
 * source cannot be read (its version's bytes were not kept, say).
 */
export function peekPreview(engine, source, typed = '') {
  if (!source?.objectId) return null;
  const { db, timeline, config, dependencies } = engine;
  const shares = new ObjectShareService(db, timeline, config);
  const resolved = shares.describe(source.objectId, source.versionId, { snapshotId: source.snapshotId });
  const fallback = () => lines([source.valueText ?? source.label ?? ''].filter(Boolean), null);
  if (resolved.status !== 'OK') return fallback();
  const { anchor = {}, metadata = {}, label, objectType } = resolved.source;
  try {
    const file = timeline.snapshotFile(resolved.internal.snapshotId, resolved.internal.filePath);
    if (!file || file.fileType === 'video') return fallback();
    const sourceFile = { path: file.path, content: timeline.blobs.get(file.contentHash) };
    const window = dependencies.tableWindow(file, sourceFile.content, anchor, { before: 3, after: 3 });
    let preview = path.extname(file.path).toLowerCase() === '.pdf'
      ? buildInspectorPreview(sourceFile, anchor, metadata, label, objectType)
      : buildSharePreview(sourceFile, anchor, metadata, 3, objectType, { display: true, columnRows: PREVIEW_ROWS, window });
    if (!preview && isTextPreviewPath(file.path)) {
      preview = buildInspectorPreview(sourceFile, anchor, metadata, label, objectType, { matchText: typed });
    }
    return compact(preview) ?? fallback();
  } catch {
    return fallback();
  }
}

/** A preview model cut down to what a terminal draws. */
export function compact(preview) {
  if (!preview) return null;
  if (Array.isArray(preview.rows) && preview.rows.length) {
    // The header row is drawn once, above the rows; a column's citation marks its name there.
    const headerNumbers = new Set(preview.headerRowNumbers ?? []);
    const isHeader = (row) => headerNumbers.has(row.rowNumber);
    const citedHeaders = [...new Set(preview.rows.filter(isHeader)
      .flatMap((row) => (row.cells ?? []).flatMap((cell, column) => (cell.cited ? [column] : []))))];
    const rows = preview.rows.filter((row) => !isHeader(row));
    const cited = rows.findIndex((row) => row.cells?.some((cell) => cell.cited));
    const from = Math.max(0, Math.min(cited < 0 ? 0 : cited - 2, rows.length - PREVIEW_ROWS));
    return {
      kind: 'table', sheet: preview.sheet ?? preview.name ?? null,
      headers: (preview.headers ?? []).map((header) => clip(header)),
      citedHeaders,
      rows: rows.slice(from, from + PREVIEW_ROWS).map((row) => ({
        number: row.rowNumber ?? null,
        cells: (row.cells ?? []).map((cell) => ({ value: clip(cell.display ?? cell.value), cited: Boolean(cell.cited) })),
      })),
    };
  }
  if (preview.kind === 'pdf') {
    const text = String(preview.text ?? '').trim();
    return lines(text.split('\n').slice(0, PREVIEW_LINES), preview.pageNumber ? `Page ${preview.pageNumber}` : null, true);
  }
  if (Array.isArray(preview.lines)) {
    const first = preview.lines.findIndex((line) => line.cited);
    const from = Math.max(0, first - 2);
    return { kind: 'lines', location: preview.location ?? null,
      lines: preview.lines.slice(from, from + PREVIEW_LINES).map((line) => ({ text: String(line.value ?? ''), cited: Boolean(line.cited) })) };
  }
  if (Array.isArray(preview.blocks)) {
    const first = preview.blocks.findIndex((block) => block.cited);
    const from = Math.max(0, first - 1);
    return { kind: 'lines', location: preview.location ?? null,
      lines: preview.blocks.slice(from, from + PREVIEW_LINES).flatMap((block) => String(block.text ?? '').split('\n')
        .map((text) => ({ text: text.replace(/^#+\s+/, ''), cited: Boolean(block.cited) }))) };
  }
  if (preview.text) return lines(String(preview.text).split('\n').slice(0, PREVIEW_LINES), preview.location ?? null, true);
  return null;
}

function lines(texts, location, cited = true) {
  return texts.length ? { kind: 'lines', location, lines: texts.map((text) => ({ text: String(text), cited })) } : null;
}

const clip = (value) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > CELL_CHARACTERS ? `${text.slice(0, CELL_CHARACTERS - 1)}…` : text;
};
