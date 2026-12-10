// The Loop's Needs Review list: sources with a potential problem, each with
// what happened in plain words. Lasso never fixes these on its own; the list
// says where to look.

const LINK_PROBLEMS = {
  STALE: { kind: 'changed', title: 'Linked value changed' },
  BROKEN: { kind: 'missing', title: 'Linked source can’t be found' },
  NEEDS_REVIEW: { kind: 'unverified', title: 'Link can’t be verified' },
};

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
/** Links described per item; a source linked from more documents says how many. */
const MAX_LINKS_PER_ITEM = 50;

/** One link as the window shows it: where it is written, what it cites and
 * what Lasso found. Values are quoted as recorded; nothing is inferred. */
export function linkDetail(dependency, fileIdAt) {
  const details = dependency.statusDetails ?? {};
  return {
    id: dependency.id,
    status: dependency.status,
    documentDirectoryId: dependency.projectId,
    documentPath: dependency.documentPath,
    documentFileId: fileIdAt(dependency.projectId, dependency.documentPath),
    text: dependency.spanText ?? '',
    label: dependency.source.label ?? null,
    linkedValue: details.linkedSourceValue ?? dependency.source.valueText ?? null,
    currentValue: details.currentSourceValue ?? null,
    anchor: dependency.source.anchor ?? null,
    issue: [details.anchorIssue, details.sourceIssue].filter(Boolean).join(' ') || null,
  };
}

/**
 * Links whose source changed, moved or no longer resolves, one item per source.
 * @param {{ projectId: string, documentPath: string, status: string,
 *   source: { projectId: string, path: string } }[]} dependencies
 * @param {(directoryId: string, filePath: string) => string | null} fileIdAt
 */
export function linkReviewItems(dependencies, fileIdAt, shown = null) {
  const grouped = new Map();
  for (const dependency of dependencies) {
    const problem = LINK_PROBLEMS[dependency.status];
    if (!problem) continue;
    const directoryId = dependency.source.projectId ?? dependency.projectId;
    const key = `${problem.kind}\u0000${directoryId}\u0000${dependency.source.path}`;
    let item = grouped.get(key);
    if (!item) {
      item = { id: `link:${key}`, kind: problem.kind, title: problem.title,
        directoryId, path: dependency.source.path, fileId: fileIdAt(directoryId, dependency.source.path),
        documentSet: new Set(), links: [] };
      grouped.set(key, item);
    }
    item.documentSet.add(dependency.documentPath);
    if (item.links.length < MAX_LINKS_PER_ITEM) item.links.push(linkDetail(dependency, fileIdAt));
  }
  return [...grouped.values()].map(({ documentSet, ...item }) => {
    const documents = [...documentSet];
    return {
      ...item,
      documents,
      // The first link's old and new value and the claim it backs, so a row can say "18,400 → 19,250".
      ...(item.kind === 'changed' ? valueChange(item.links[0], (value) => shown?.(item.directoryId, item.path, item.links[0]?.anchor, value)) : {}),
      detail: item.kind === 'changed'
        ? `Changed since it was linked in ${plural(documents.length, 'document')}. The documents still show the earlier value.`
        : item.kind === 'unverified'
          ? `Lasso can’t confirm the linked text in ${plural(documents.length, 'document')} still matches it.`
          : `${plural(documents.length, 'document')} link to it, but it is no longer where it was.`,
    };
  });
}

/**
 * A changed link's values and claim, as a review row shows them, with the
 * values as a worksheet shows them when `shown` finds them different.
 */
function valueChange(link, shown) {
  if (!link) return {};
  const beforeDisplay = shown(link.linkedValue);
  const afterDisplay = shown(link.currentValue);
  return { before: link.linkedValue, after: link.currentValue, claim: link.text || null, document: link.documentPath ?? null,
    ...(beforeDisplay ? { beforeDisplay } : {}), ...(afterDisplay ? { afterDisplay } : {}) };
}

/** Files Lasso could only partly read: damaged, protected or too large to index whole. */
export function readingReviewItems(directoryId, failures, fileIdAt) {
  return failures.filter((failure) => failure.code !== 'UNSUPPORTED_FORMAT').map((failure) => ({
    id: `reading:${directoryId}:${failure.path}`, kind: 'unreadable', title: 'Couldn’t be fully read',
    directoryId, path: failure.path, fileId: fileIdAt(directoryId, failure.path), documents: [],
    detail: failure.reason || 'Lasso could read only part of this file.',
  }));
}

/** A folder that is missing, withheld by macOS, or could not be started. */
export function directoryReviewItems(directories) {
  return directories.filter((directory) => directory.issue).map((directory) => ({
    id: `directory:${directory.id}`, kind: 'directory', title: 'Directory needs attention',
    directoryId: directory.id, path: null, fileId: null, documents: [], detail: directory.issue,
  }));
}

/** Active links whose source has changed since: recipients still see the old version. */
export function shareReviewItems(shares) {
  return shares.filter((share) => share.drifted).map((share) => ({
    id: `share:${share.id}`, kind: 'drifted', title: 'Changed since you shared it',
    directoryId: share.directoryId, path: share.path, fileId: share.fileId,
    documents: [],
    before: share.sharedValue ?? null, after: share.currentValue ?? null,
    ...(share.sharedDisplay ? { beforeDisplay: share.sharedDisplay } : {}),
    ...(share.currentDisplay ? { afterDisplay: share.currentDisplay } : {}),
    claim: share.claim ?? null, document: share.documentPath ?? null,
    detail: 'The share link still shows the version you shared. Share it again to send the current one.',
  }));
}
