// Cross-directory token pre-filter for large workspaces (50–500+ directories).
//
// Keeps a compact inverted index of tokens and 2/3-character prefixes per active
// directory snapshot so each keystroke in a 500-directory workspace only scores
// the handful of directories that actually mention the typed words (plus any
// active document or linked-source owner), instead of invoking full per-folder
// prediction on hundreds of unrelated directories.

import { wordTokens } from './text-similarity.js';

export const ROUTER_MIN_PROJECTS = 20;

const TOKEN_RE = /[\p{L}\p{N}]{2,}/gu;
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'was', 'were', 'with', 'that', 'this', 'from',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'our', 'can', 'will',
  'into', 'over', 'then', 'than', 'when', 'what', 'which', 'where', 'who',
  'all', 'any', 'its', 'per', 'via', 'been', 'also', 'more', 'most', 'some',
  'of', 'in', 'to', 'is', 'as', 'at', 'by', 'on', 'or', 'an', 'it', 'be',
  'we', 'he', 'she', 'do', 'if', 'no', 'so', 'up', 'my',
]);

function extractRawTokens(text, target) {
  if (typeof text !== 'string' || !text) return;
  const lower = text.toLowerCase();
  const matches = lower.match(TOKEN_RE);
  if (!matches) return;
  for (const token of matches) {
    target.add(token);
  }
}

function addPosting(map, key, projectId) {
  let bucket = map.get(key);
  if (!bucket) {
    bucket = new Set();
    map.set(key, bucket);
  }
  bucket.add(projectId);
}

function removePosting(map, key, projectId) {
  const bucket = map.get(key);
  if (!bucket) return;
  bucket.delete(projectId);
  if (bucket.size === 0) map.delete(key);
}

export class WorkspaceTokenRouter {
  constructor(dependencies, { minProjects = ROUTER_MIN_PROJECTS } = {}) {
    this.dependencies = dependencies;
    this.minProjects = minProjects;
    // projectId -> { snapshotId, tokens: Set<string>, prefixes: Set<string> }
    this.entries = new Map();
    this.byToken = new Map();
    this.byPrefix2 = new Map();
    this.byPrefix3 = new Map();
  }

  /** Removes a directory from the inverted index (on removal, pause, or reindex). */
  remove(projectId) {
    const existing = this.entries.get(projectId);
    if (!existing) return;
    for (const token of existing.tokens) removePosting(this.byToken, token, projectId);
    for (const prefix of existing.prefixes2) removePosting(this.byPrefix2, prefix, projectId);
    for (const prefix of existing.prefixes3) removePosting(this.byPrefix3, prefix, projectId);
    this.entries.delete(projectId);
  }

  /** Drops all cached directory postings. */
  clear() {
    this.entries.clear();
    this.byToken.clear();
    this.byPrefix2.clear();
    this.byPrefix3.clear();
  }

  /** Ensures `project`'s current snapshot tokens are indexed. */
  syncProject(project) {
    const snapshotId = project.currentSnapshotId;
    if (!snapshotId) {
      this.remove(project.id);
      return;
    }
    const existing = this.entries.get(project.id);
    if (existing && existing.snapshotId === snapshotId) return;
    this.remove(project.id);

    const tokens = new Set();
    extractRawTokens(project.name, tokens);

    const searchIndex = this.dependencies.usesSearchIndex?.(project.id, snapshotId)
      ? this.dependencies.searchIndexFor?.(project.id, snapshotId)
      : null;

    if (searchIndex) {
      for (const token of searchIndex.own?.tokens ?? []) extractRawTokens(token, tokens);
      for (const token of searchIndex.text?.tokens ?? []) extractRawTokens(token, tokens);
      for (const variable of searchIndex.variables ?? []) extractRawTokens(variable, tokens);
      for (const words of searchIndex.pathWords ?? []) {
        for (const word of words) extractRawTokens(word, tokens);
      }
      for (const p of searchIndex.paths ?? []) extractRawTokens(p, tokens);
    } else {
      const objects = this.dependencies.objectsAt?.(project.id, snapshotId) ?? [];
      for (const object of objects) {
        extractRawTokens(object.label, tokens);
        extractRawTokens(object.path, tokens);
        extractRawTokens(object.valueText, tokens);
        extractRawTokens(object.searchText, tokens);
        if (object.metadata?.variable) extractRawTokens(object.metadata.variable, tokens);
        if (object.metadata?.column) extractRawTokens(object.metadata.column, tokens);
        if (object.metadata?.row) extractRawTokens(object.metadata.row, tokens);
      }
    }

    const aliases = this.dependencies.aliasesForProject?.(project.id) ?? [];
    for (const alias of aliases) extractRawTokens(alias.name, tokens);

    const prefixes2 = new Set();
    const prefixes3 = new Set();
    for (const token of tokens) {
      addPosting(this.byToken, token, project.id);
      const p2 = token.slice(0, 2);
      prefixes2.add(p2);
      if (token.length >= 3) prefixes3.add(token.slice(0, 3));
    }
    for (const p2 of prefixes2) addPosting(this.byPrefix2, p2, project.id);
    for (const p3 of prefixes3) addPosting(this.byPrefix3, p3, project.id);

    this.entries.set(project.id, { snapshotId, tokens, prefixes2, prefixes3 });
  }

  /**
   * Returns the subset of `projects` that could match the typed sentence around
   * `cursor`, or all `projects` when below `minProjects` or when no selective
   * query words are present.
   */
  route(projects, sentence, { alwaysInclude = [] } = {}) {
    if (!Array.isArray(projects) || projects.length <= this.minProjects) return projects;
    const activeIds = new Set(projects.map((p) => p.id));
    // Prune stale entries for directories no longer active.
    for (const id of [...this.entries.keys()]) {
      if (!activeIds.has(id)) this.remove(id);
    }
    for (const project of projects) this.syncProject(project);

    const rawWords = String(sentence ?? '').toLowerCase().match(TOKEN_RE) ?? [];
    const wordList = [...new Set([...rawWords, ...wordTokens(sentence ?? '')])];
    const selective = wordList.filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
    if (!selective.length) return projects;

    const matchedIds = new Set();
    for (const id of alwaysInclude) {
      if (id && activeIds.has(id)) matchedIds.add(id);
    }

    for (const word of selective) {
      // Exact token match
      const exact = this.byToken.get(word);
      if (exact) {
        for (const id of exact) matchedIds.add(id);
      }
      // Prefix match (covers partially typed words, plurals, and inflections)
      if (word.length >= 3) {
        const p3 = this.byPrefix3.get(word.slice(0, 3));
        if (p3) {
          for (const id of p3) matchedIds.add(id);
        }
      } else if (word.length === 2) {
        const p2 = this.byPrefix2.get(word);
        if (p2) {
          for (const id of p2) matchedIds.add(id);
        }
      }
    }

    if (matchedIds.size === 0) return [];
    if (matchedIds.size >= projects.length) return projects;
    return projects.filter((project) => matchedIds.has(project.id));
  }
}
