// Interactions in the private source inspector. Targets are links emitted
// for the pinned snapshot, never paths or URLs supplied by a model.
function bindFeaturePicker(root, picker) {
  const targets = new Map();
  const identity = (element, feature) => JSON.stringify([element, feature]);
  for (const option of picker.options) {
    if (option.value && !option.defaultSelected) {
      targets.set(identity(option.dataset.element, option.dataset.feature), option.value);
    }
  }
  const follow = url => {
    if (!url?.startsWith('/inspect?')) return;
    const target = new URL(url, root.location.origin);
    const accent = new URLSearchParams(root.location.search).get('accent');
    if (accent) target.searchParams.set('accent', accent);
    root.location.assign(target);
  };
  picker.addEventListener('change', () => {
    const url = picker.value;
    // Back navigation returns to the feature shown by this preview.
    picker.selectedIndex = Array.from(picker.options).findIndex(option => option.defaultSelected);
    follow(url);
  });

  const svg = root.querySelector('svg[data-interactive]');
  if (!svg) return;
  const links = new Map();
  for (const wire of svg.querySelectorAll('[data-model-feature]')) {
    const target = targets.get(identity(wire.dataset.modelElement, wire.dataset.modelFeature));
    if (!target) continue;
    links.set(wire, target);
    wire.dataset.pickable = 'true';
  }
  // Orbiting captures the pointer on the SVG. Remember the path at press
  // time and cancel the pick even if a drag later returns to its origin.
  let press;
  svg.addEventListener('pointerdown', event => {
    const url = links.get(event.target);
    press = !event.shiftKey && event.button === 0 && url
      ? { url, id: event.pointerId, x: event.clientX, y: event.clientY } : null;
  });
  const moved = event => press && (press.id !== event.pointerId ||
    Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4);
  svg.addEventListener('pointermove', event => { if (moved(event)) press = null; });
  svg.addEventListener('pointercancel', () => { press = null; });
  svg.addEventListener('lostpointercapture', () => { press = null; });
  svg.addEventListener('pointerup', event => {
    if (press && !moved(event)) follow(press.url);
    press = null;
  });
}

function bindRecording(root, audio) {
  // Some players ignore the end of a media fragment. Stop there explicitly,
  // and let the next Play start at the cited time again.
  const start = Number(audio.dataset.start), end = Number(audio.dataset.end);
  if (!(start >= 0 && end > start && Number.isFinite(end))) return;
  const seek = () => {
    if (audio.currentTime < start || audio.currentTime >= end) audio.currentTime = start;
  };
  audio.addEventListener('loadedmetadata', seek, { once: true });
  // timeupdate alone may arrive a quarter second after the end. Schedule
  // against the media clock and recheck it after buffering, seeks or rate changes.
  let timer;
  const checkEnd = () => {
    clearTimeout(timer);
    if (audio.paused) return;
    if (audio.currentTime >= end) {
      audio.pause();
      audio.currentTime = end;
    } else if (audio.playbackRate > 0) {
      timer = setTimeout(checkEnd, Math.max(5, (end - audio.currentTime) * 1000 / audio.playbackRate));
    }
  };
  audio.addEventListener('play', () => { seek(); checkEnd(); });
  for (const event of ['playing', 'timeupdate', 'ratechange', 'seeked', 'pause']) audio.addEventListener(event, checkEnd);
  for (const button of root.querySelectorAll('[data-word-start]')) {
    button.addEventListener('click', () => {
      const at = Number(button.dataset.wordStart);
      if (at >= start && at < end) audio.currentTime = at;
    });
  }
}

export function bindThreadInspector(root) {
  // The same link can be opened in a browser outside the native panel.
  // Only the panel can carry out its citation actions.
  if (!globalThis.webkit?.messageHandlers?.inspector) {
    for (const button of root.querySelectorAll?.('[data-action]') ?? []) button.remove();
    const toolbar = root.querySelector('.inspector-toolbar');
    if (toolbar && !toolbar.childElementCount) toolbar.remove();
  }
  const toggle = root.querySelector('[data-thread-toggle]');
  const details = root.querySelector('#thread-details');
  const preview = root.querySelector('#thread-preview');
  const audio = root.querySelector('[data-thread-audio]');
  toggle.addEventListener('click', () => {
    details.hidden = !details.hidden;
    preview.hidden = !details.hidden;
    toggle.setAttribute('aria-expanded', String(!details.hidden));
    if (preview.hidden) audio?.pause();
  });
  const picker = root.querySelector('[data-thread-picker]');
  if (picker) bindFeaturePicker(root, picker);
  if (audio) bindRecording(root, audio);
}
