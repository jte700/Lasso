// Private inspector content only. Never used to build a recipient page.
const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[ch]);
const compact = value => Number.isFinite(value) ? Number(value.toFixed(6)) : '—';
const vector = values => Array.isArray(values) ? values.map(compact).join(', ') : '—';
const confidence = value => Number.isFinite(value) ? ` · ${Math.round(value * 100)}% confidence` : '';
const origin = value => ({ manual: 'Manually asserted', inferred: 'Inferred', deterministic: 'Deterministic' })[value] ?? 'Unspecified';
const time = ms => {
  const minutes = Math.floor(ms / 60_000);
  const seconds = ((ms % 60_000) / 1000).toFixed(3).padStart(6, '0');
  return `${minutes}:${seconds}`;
};
const recordingLabel = audio => [`${time(audio.startMs)}–${time(audio.endMs)}`, audio.speaker,
  audio.track != null && `Track ${audio.track}`].filter(Boolean).join(' · ');

function inspectorUrl(node) {
  // An object may retain a version across snapshots with different source
  // bytes. Both pins matter when following a feature or recording.
  return '/inspect?' + new URLSearchParams({
    object: node.id, version: node.versionId, snapshot: node.snapshotId, related: '1',
  });
}

function featureDetails(node) {
  const feature = node.feature;
  if (!feature) return '';
  const unit = escape(feature.units);
  const kind = feature.kind === 'hole' ? 'Hole' : feature.kind === 'cylinder' ? 'Cylinder' : escape(feature.kind);
  return `<section>
    <strong>${kind} · Ø${compact(feature.diameter)} ${unit} × ${compact(feature.length)} ${unit}</strong>
    <div>${origin(feature.origin)} from STEP geometry${confidence(feature.confidence)} · ${escape(feature.verification)}</div>
    ${feature.ambiguous ? '<div class="thread-warning">Ambiguous identity across revisions</div>' : ''}
    <div>Center in part coordinates (${vector(feature.center)}) ${unit} · Axis (${vector(feature.axis)})</div>
    <small>Feature ID ${escape(node.anchor?.featureId)}${feature.nativeId ? ' · Native ID ' + escape(feature.nativeId) : ''}</small>
  </section>`;
}

// Edge details may include raw machine data. Show only fields intended for a
// person, preserving the original timestamp offsets and measurement units.
function observation(details) {
  if (!details) return '';
  const scalar = value => typeof value === 'string' || Number.isFinite(value);
  const { stage, start, end, measured, units, errorMm } = details;
  const fields = [details.reason, details.operation, details.occurrence, details.parameter,
    scalar(start) && scalar(end) && `${start} – ${end}`, details.timestamp, details.characteristic,
    scalar(measured) && `Measured ${measured} ${scalar(units) ? units : ''}`, details.result,
    Number.isFinite(errorMm) && `Registration error ${compact(errorMm)} mm`].filter(scalar);
  const label = stage === 'execution' ? 'Execution' : stage === 'inspection' ? 'Inspection' : stage === 'telemetry' ? 'Telemetry' : null;
  if (label) fields.unshift(label);
  return fields.length ? `<div>${escape(fields.join(' · '))}</div>` : '';
}

function sourceLink({ node, edge }) {
  const caption = [node.path, node.snapshotVersion != null && `Snapshot ${node.snapshotVersion}`].filter(Boolean).join(' · ');
  const value = node.audio?.transcript ?? node.valueText;
  const label = node.audio ? 'Recording excerpt' : node.label;
  const attribution = edge ? `${String(edge.type).replaceAll('_', ' ')} · ${origin(edge.origin)}${confidence(edge.confidence)}` : '';
  return `<a href="${escape(inspectorUrl(node))}">
    <strong>${escape(label)}</strong>
    ${node.needsReview ? '<span class="thread-warning">Review required</span>' : ''}
    ${edge?.sourceChanged ? '<span class="thread-warning">Cited source changed or removed</span>' : ''}
    <small>${escape(caption)}</small>
    ${node.audio ? `<div>Transcript · ${escape(recordingLabel(node.audio))}</div>` : ''}
    ${value && !label.includes(value) && String(edge?.details?.measured) !== value
      ? `<div>${escape(String(value).slice(0, 500))}</div>` : ''}
    ${observation(edge?.details)}
    ${edge ? `<small>${escape(attribution)}</small>` : ''}
  </a>`;
}

function group(title, rows) {
  return rows.length ? `<section><h3>${title} · ${rows.length}</h3>${rows.map(sourceLink).join('')}</section>` : '';
}

function featurePicker(node, features) {
  return `<select aria-label="Choose a feature" data-thread-picker>
    <option value="" disabled${node.feature ? '' : ' selected'}>Choose a feature (${features.length})</option>
    ${features.map(feature => `<option value="${escape(inspectorUrl(feature))}"
      data-element="${escape(feature.anchor.elementId)}" data-feature="${escape(feature.anchor.featureId)}"
      ${feature.id === node.id ? 'selected' : ''}>${escape(feature.label)}</option>`).join('')}
  </select>`;
}

export function renderThreadRecording(audio) {
  const valid = typeof audio.url === 'string' && audio.url.startsWith('/api/')
    && Number.isFinite(audio.startMs) && audio.startMs >= 0 && Number.isFinite(audio.endMs) && audio.endMs > audio.startMs;
  if (!valid) return '<p class="preview-unavailable">No playable interval is available.</p>';
  return `<div class="preview-scroll thread-audio">
    <strong>${escape(recordingLabel(audio))}</strong>
    <audio controls preload="metadata" data-thread-audio src="${escape(audio.url)}"
      data-start="${audio.startMs / 1000}" data-end="${audio.endMs / 1000}"></audio>
    ${audio.transcript ? `<h3>Transcript</h3><div>${escape(audio.transcript)}</div>` : ''}
    ${audio.words?.length ? `<details><summary>Word timings</summary>
      ${audio.words.map(word => `<button type="button" data-word-start="${word.startMs / 1000}">
        ${escape(word.text)} <small>${time(word.startMs)}–${time(word.endMs)}</small></button>`).join('')}
    </details>` : ''}
    ${audio.summary ? `<h3>AI summary</h3><div>${escape(audio.summary)}</div>` : ''}
  </div>`;
}

export function renderThreadPanel(thread, previewLabel, content) {
  const { node, upstream, downstream, revisions, features, needsReview } = thread;
  const count = upstream.length + downstream.length;
  return `<style>
    #thread-preview:not([hidden]){display:contents}
    #thread-details,.thread-audio{overflow-wrap:anywhere;padding:12px 14px}
    #thread-details h3,.thread-audio h3{margin:12px 0 4px;color:var(--text2);font-size:11px;font-weight:600}
    #thread-details section:first-child h3{margin-top:0}
    #thread-details strong{font-weight:600}
    #thread-details small{display:block;font-size:11px;color:var(--text2)}
    #thread-details a{display:block;border-top:1px solid var(--line);padding:8px 2px;color:inherit;text-decoration:none}
    #thread-details a strong{color:var(--accent)}
    #thread-details a:hover strong{text-decoration:underline}
    .thread-warning{font-weight:600;color:var(--red);margin-inline-start:4px}
    .thread-audio audio{display:block;width:100%;margin:10px 0}
    .thread-audio details{margin:8px 0}
    .thread-audio summary{cursor:pointer;color:var(--text2)}
    .thread-audio button{cursor:pointer;padding:4px 8px;border:none;border-radius:5px;background:var(--canvas);color:inherit;margin:4px 3px 0 0}
    .thread-audio button small{font-variant-numeric:tabular-nums;color:var(--text2)}
    .thread-head{padding:6px 9px;flex-wrap:wrap;gap:6px}
    .thread-head select,.thread-head button{font:inherit;font-size:11px;border:1px solid var(--line);background:var(--paper);color:inherit;padding:4px 7px;border-radius:5px}
    .thread-head select{flex:1;min-width:6em;max-width:100%;text-overflow:ellipsis}
    .thread-head button{cursor:pointer;font-weight:600;margin-left:auto}
    .thread-head button[aria-expanded="true"]{background:var(--accent);color:#fff}
    .model-plan-svg:not([data-dragging]) [data-pickable]{cursor:pointer}
    .model-plan-svg:not([data-dragging]) [data-pickable]:hover{stroke:var(--model-blue);stroke-width:2}
  </style>
  <div class="preview-heading thread-head">
    <span>${escape(previewLabel)}</span>
    ${features.length ? featurePicker(node, features) : ''}
    ${needsReview ? '<span class="thread-warning">Review required</span>' : ''}
    <button type="button" aria-controls="thread-details" aria-expanded="false" data-thread-toggle>Digital thread${count ? ' · ' + count : ''}</button>
  </div>
  <div id="thread-preview">${content}</div>
  <div id="thread-details" class="preview-scroll" hidden>
    ${thread.truncated ? '<p class="thread-warning">Only part of the dependency graph is shown.</p>' : ''}
    ${featureDetails(node)}
    ${group('Earlier revisions', revisions.map(revision => ({ node: revision })))}
    ${group('Upstream sources', upstream)}
    ${group('Downstream dependencies', downstream)}
    ${count ? '' : '<p>No linked sources or dependencies for this version.</p>'}
    ${thread.truncated ? '<p>Showing a partial list of related sources.</p>' : ''}
  </div>`;
}
