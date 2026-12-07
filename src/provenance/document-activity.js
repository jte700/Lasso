// A checked document's activity, newest first: what happened to it, when,
// and who did it, as Check a Document's Activity tab lists it. For a file in
// a followed folder that is every save Lasso recorded (who saved it, and
// how Lasso came to see it), each AI's write into it, a write whose words
// have since gone included, the folder's first reading, and the words a
// save brought that no record explains (unverified, or pasted at once). For
// a file a record came with, the record's AI writes and its signing; for an
// Office file, what its properties say of who made and last saved it. Only
// what a record or the file says is listed; nothing is guessed from the words.

/** The most saves one report lists; the rest are counted. */
export const MOST_ACTIVITY_SAVES = 60;

/** Saves that changed nothing anyone wrote: a newer reader reading again, Lasso writing its own record. */
const NO_ONES_SAVE = new Set(['REINDEX', 'AI_RECORD']);

/**
 * The events, newest first, and how many earlier saves were left out:
 * { activity: [event], activityEarlier }. Each event has an id, a kind
 * (ai, save, firstRead, unrecorded, signed, created, wordSave) and `at`, an
 * ISO time or null when nothing says when. A save, and an AI's write into a
 * followed file, also has `changeId`: the file change `/api/loop/change`
 * opens to show what it changed.
 */
export function activityOf(authorship, { answer, record, properties, firstRead }) {
  const events = [];
  const marks = new Map((answer?.marks ?? []).map((mark) => [mark.id, mark]));
  const arrivals = arrivalsOf(answer);
  let earlier = 0;
  let changeOf = () => null;
  if (answer?.projectId) {
    const file = fileOf(authorship, answer);
    if (file) {
      for (const mark of goneMarks(authorship, file.projectFileId, marks)) marks.set(mark.id, mark);
      const snapshots = markSnapshots(authorship, [...marks.keys()]);
      changeOf = changesIn(authorship, file.projectFileId, snapshots);
      const listed = savesOf(authorship, file.projectFileId, new Set(snapshots.values()));
      earlier = listed.earlier;
      for (const save of listed.saves) {
        const brought = arrivals.take(save.at);
        events.push({ ...save, ...brought, ...(save.oldest && firstRead ? { stillUnrecorded: firstRead.characters } : {}) });
      }
    }
  }
  for (const mark of marks.values()) events.push({ id: `ai:${mark.id}`, kind: 'ai', at: mark.at ?? null, changeId: changeOf(mark.id), mark });
  if (record?.writtenAt && record.state !== 'none') {
    events.push({ id: 'signed', kind: 'signed', at: record.writtenAt, by: record.by, you: Boolean(record.you),
      valid: record.valid !== false, unchanged: record.unchanged ?? null });
  }
  if (!answer?.projectId && properties) {
    if (properties.createdBy || properties.created) {
      events.push({ id: 'created', kind: 'created', at: properties.created ?? null, by: properties.createdBy ?? null, app: properties.app ?? null });
    }
    if (properties.lastSavedBy || properties.saved) {
      // Words a record does not explain were added in a save after it was signed: Word names who made the last one.
      const brought = arrivals.take(null, properties.lastSavedBy);
      events.push({ id: 'wordSave', kind: 'wordSave', at: properties.saved ?? null, by: properties.lastSavedBy ?? null,
        app: properties.app ?? null, ...brought });
    }
  }
  for (const left of arrivals.rest()) events.push(left);
  return { activity: newestFirst(events), activityEarlier: earlier };
}

/** The followed file's current entry, or null when its folder no longer holds it. */
function fileOf(authorship, answer) {
  try {
    const project = authorship.timeline.getProject(answer.projectId);
    return project.currentSnapshotId ? authorship.timeline.snapshotFile(project.currentSnapshotId, answer.path) : null;
  } catch {
    return null;
  }
}

/** Marks some version of the file held that the current one does not: each wrote words since taken out. */
function goneMarks(authorship, projectFileId, present) {
  const ids = new Set();
  for (const row of authorship.db.prepare('SELECT spans_json FROM ai_spans WHERE project_file_id = ?').all(projectFileId)) {
    for (const span of parsed(row.spans_json)) if (span?.m && !present.has(span.m)) ids.add(span.m);
  }
  return ids.size ? authorship.markViews([...ids].map((id) => [id, { kept: 0, editedInside: 0 }])) : [];
}

/** The save each mark's words were first found in: snapshot id by mark id. */
function markSnapshots(authorship, ids) {
  const found = new Map();
  const read = authorship.db.prepare('SELECT matched_snapshot_id AS snapshot FROM ai_marks WHERE id = ?');
  for (const id of ids) {
    const row = read.get(id);
    if (row?.snapshot) found.set(id, row.snapshot);
  }
  return found;
}

/**
 * The file change each mark's words arrived in, by mark id, so its event
 * opens to what that save changed; null for a mark no save of this file holds.
 */
function changesIn(authorship, projectFileId, snapshots) {
  const read = authorship.db.prepare(`SELECT fc.id FROM file_changes fc JOIN timeline_events e ON e.id = fc.event_id
    WHERE fc.project_file_id = ? AND e.resulting_snapshot_id = ? LIMIT 1`);
  const found = new Map();
  for (const [markId, snapshot] of snapshots) {
    const row = read.get(projectFileId, snapshot);
    if (row) found.set(markId, row.id);
  }
  return (markId) => found.get(markId) ?? null;
}

/**
 * The file's saves, newest first, at most `MOST_ACTIVITY_SAVES` and the
 * oldest always: { saves, earlier }. A save an AI is credited with that
 * brought an AI's recorded words is left to that write's own event.
 */
function savesOf(authorship, projectFileId, aiSnapshots) {
  const rows = authorship.db.prepare(`SELECT fc.id, fc.change_type, fc.path_before, fc.path_after,
      json_extract(fc.structured_diff_json, '$.added') AS added, json_extract(fc.structured_diff_json, '$.removed') AS removed,
      e.occurred_at, e.source, e.resulting_snapshot_id, a.display_name AS actor_name, a.actor_type,
      i.display_name AS initiator_name, i.actor_type AS initiator_type, x.request_text
    FROM file_changes fc JOIN timeline_events e ON e.id = fc.event_id JOIN actors a ON a.id = e.actor_id
    LEFT JOIN actors i ON i.id = e.initiated_by_actor_id LEFT JOIN agent_executions x ON x.id = e.agent_execution_id
    WHERE fc.project_file_id = ? ORDER BY e.occurred_at DESC, fc.rowid DESC`).all(projectFileId)
    .filter((row) => !NO_ONES_SAVE.has(row.source))
    .filter((row) => !(row.actor_type === 'AI_AGENT' && aiSnapshots.has(row.resulting_snapshot_id)));
  const kept = rows.length > MOST_ACTIVITY_SAVES ? [...rows.slice(0, MOST_ACTIVITY_SAVES - 1), rows.at(-1)] : rows;
  return {
    earlier: rows.length - kept.length,
    saves: kept.map((row) => {
      const oldest = row === rows.at(-1);
      const lines = Number.isInteger(row.added) && Number.isInteger(row.removed) ? { added: row.added, removed: row.removed } : null;
      return {
        id: `save:${row.id}`,
        changeId: row.id,
        kind: oldest && row.source === 'IMPORT' ? 'firstRead' : 'save',
        at: row.occurred_at,
        change: row.change_type,
        source: row.source,
        actor: { name: row.actor_name, type: row.actor_type },
        initiator: row.initiator_name ? { name: row.initiator_name, type: row.initiator_type } : null,
        request: row.request_text ?? null,
        renamedFrom: ['RENAMED', 'MOVED'].includes(row.change_type) ? row.path_before : null,
        lines: oldest ? null : lines,
        oldest,
      };
    }),
  };
}

/**
 * The words no record explains, grouped by the save that brought them:
 * `take(at, savedBy)` hands over (once) what arrived at that time, or with
 * no time from that saver; `rest()` gives what no save took, as events.
 */
function arrivalsOf(answer) {
  const groups = new Map();
  const add = (key, field, part, describe) => {
    const group = groups.get(key) ?? { at: part.at, savedBy: part.savedBy ?? null };
    const entry = group[field] ?? describe();
    entry.characters += visible(part.text);
    entry.parts += 1;
    group[field] = entry;
    groups.set(key, group);
    return entry;
  };
  for (const part of answer?.unverified ?? []) {
    const arrival = part.arrival ?? {};
    add(`${arrival.at ?? ''}\u0000${arrival.savedBy ?? ''}`, 'unverified', { text: part.text, at: arrival.at ?? null, savedBy: arrival.savedBy },
      () => ({ characters: 0, parts: 0, savedBy: arrival.savedBy ?? null, after: arrival.after ?? null, afterYou: Boolean(arrival.afterYou) }));
  }
  for (const part of answer?.pastedAtOnce ?? []) {
    const burst = part.burst ?? {};
    const entry = add(`${burst.at ?? ''}\u0000`, 'pastedAtOnce', { text: part.text, at: burst.at ?? null },
      () => ({ characters: 0, parts: 0, words: 0, seconds: burst.seconds ?? null }));
    entry.words += burst.words ?? 0;
  }
  const brought = (group) => ({ unverified: group.unverified ?? null, pastedAtOnce: group.pastedAtOnce ?? null });
  return {
    take(at, savedBy = undefined) {
      const found = [...groups.entries()].filter(([, group]) => (at ? group.at === at : !group.at && (savedBy === undefined || !group.savedBy || group.savedBy === savedBy)));
      if (!found.length) return {};
      for (const [key] of found) groups.delete(key);
      const merged = found.map(([, group]) => brought(group));
      return { unverified: merged.find((entry) => entry.unverified)?.unverified ?? null,
        pastedAtOnce: merged.find((entry) => entry.pastedAtOnce)?.pastedAtOnce ?? null };
    },
    rest() {
      return [...groups.values()].map((group, index) => ({ id: `unrecorded:${index}`, kind: 'unrecorded', at: group.at ?? null, ...brought(group) }));
    },
  };
}

/**
 * Newest first. An event nothing dates comes first, since what it tells of
 * happened after the record it is measured against, except the file's
 * making, which comes last.
 */
function newestFirst(events) {
  const time = (event) => {
    if (event.at) return Date.parse(event.at);
    return event.kind === 'created' ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
  };
  return events
    .map((event, index) => ({ event, index, time: time(event) }))
    .sort((a, b) => (a.time === b.time ? a.index - b.index : (b.time > a.time ? 1 : -1)))
    .map(({ event }) => event);
}

const visible = (text) => String(text ?? '').replace(/\s+/g, '').length;

function parsed(json) {
  try { return JSON.parse(json ?? '[]'); } catch { return []; }
}
