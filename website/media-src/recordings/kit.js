// What the recordings share: timing, Outlook's compose window, Lasso's card and the lens. Every frame is a pure
// function of t (ms), so render.mjs can step a film and it comes out the same each time. Sizes are the Mac's points.
export const Q = new URLSearchParams(location.search);
export const theme = Q.get('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
document.documentElement.dataset.theme = theme;
export const dark = theme === 'dark';
export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const seg = (t, a, b) => clamp((t - a) / (b - a));
export const inOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
export const mix = (a, b, u) => a + (b - a) * u;

// A spring from 0 to 1 (mass 1), released at time s seconds; v0 is its starting speed.
export function spring(s, k, c, v0 = 0) {
  if (s <= 0) return 0;
  const w = Math.sqrt(k), z = c / (2 * w);
  if (z < 1) {
    const wd = w * Math.sqrt(1 - z * z);
    return 1 + Math.exp(-z * w * s) * (-Math.cos(wd * s) + ((v0 - z * w) / wd) * Math.sin(wd * s));
  }
  return 1 + (-1 + (v0 - w) * s) * Math.exp(-w * s);
}
// A spring at rest at 0 kicked with speed v: how far it is from rest.
export function kick(s, k, c, v) {
  if (s <= 0) return 0;
  const w = Math.sqrt(k), z = c / (2 * w), wd = w * Math.sqrt(1 - z * z);
  return (v / wd) * Math.exp(-z * w * s) * Math.sin(wd * s);
}

// A person's script: keys typed at a human pace, with a seeded hand so every render is the same.
export function script(seed = 7) {
  const ev = [];
  let T = 0;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const s = {
    ev, rnd,
    get T() { return T; },
    wait(ms) { T += ms; },
    push(k, extra = {}) { ev.push({ t: T, k, ...extra }); },
    type(text, pace = 1) {
      for (let i = 0; i < text.length; i++) {
        const ch = text[i], prev = text[i - 1];
        let d = 50 + rnd() * 40;
        if (prev === ' ') d += 25 + rnd() * 55;
        if (/[0-9.,]/.test(ch)) d += 28;
        if (/[A-Z\\]/.test(ch)) d += 55;
        T += d * pace;
        s.push('ch', { ch });
      }
    },
    press(k, gap = 0, extra) { T += gap; s.push(k, extra); },
  };
  return s;
}

// Widths of text in a given font, measured once each.
export function measurer(font) {
  const el = document.createElement('div');
  el.className = 'measure';
  el.style.font = font;
  document.body.append(el);
  const seen = new Map();
  return (text) => {
    if (!seen.has(text)) { el.textContent = text; seen.set(text, el.getBoundingClientRect().width); }
    return seen.get(text);
  };
}

// Where a pointer move puts the pointer at time t: an eased glide with a slight arc, as a hand moves it.
export function pointerAt(p, t, target = (q) => q) {
  const to = target(p);
  if (!p.dur) return to;
  const u = inOut(seg(t, p.t, p.t + p.dur));
  const dx = to.x - p.from.x, dy = to.y - p.from.y, len = Math.hypot(dx, dy) || 1;
  const arc = Math.sin(Math.PI * u) * Math.min(18, len * 0.08);
  return { x: mix(p.from.x, to.x, u) + (-dy / len) * arc, y: mix(p.from.y, to.y, u) + (dx / len) * arc };
}
export const CURSORS = { arrow: { w: 28, h: 40, hx: 5, hy: 5 }, ibeam: { w: 23, h: 22, hx: 12, hy: 11 }, hand: { w: 32, h: 32, hx: 12, hy: 4 } };
export function placePointer(el, p, kind) {
  if (!p) { el.style.opacity = 0; return; }
  const spec = CURSORS[kind];
  el.src = `real/cursor-${kind}.png`;
  el.style.width = `${spec.w}px`; el.style.height = `${spec.h}px`;
  el.style.transform = `translate(${(p.x - spec.hx).toFixed(2)}px, ${(p.y - spec.hy).toFixed(2)}px)`;
  el.style.opacity = 1;
}

// The caret holds still while keys are pressed and blinks once they stop, as AppKit's does.
export function caretOn(t, typedAt, clickAt = -1e9) {
  const quiet = t - Math.max(typedAt, clickAt, 0);
  if (quiet < 600) return true;
  return Math.floor((quiet - 600) / 530) % 2 === 1;
}

// ---------- Outlook's compose window ----------
const glyph = (name, x, y, w, h, extra = '') =>
  `<i class="glyph" style="--m:url(real/outlook/${name}.png);left:${x}px;top:${y}px;width:${w}px;height:${h}px${extra}"></i>`;
const LIGHTS = '<i class="light" style="left:18px;background:#ff5f57"></i><i class="light" style="left:41px;background:#febc2e"></i><i class="light" style="left:64px;background:#28c840"></i>';

// The compose window at (0, 0), w x h points. `to` is a list of names drawn as Outlook's recipient chips.
export function outlook({ w = 866, h = 600, subject = '', account = 'alex@riverbend.co', from = 'Alex Rivera', to = [], draft = 'Draft saved just now', body = '' }) {
  const R = (x) => w - 866 + x;   // what sits at the right keeps its distance from the right edge
  let s = `<div class="ol" style="width:${w}px;height:${h}px">`;
  s += `<div class="titlebar"></div>${LIGHTS}<div class="abs title">${esc(subject || 'Untitled')} • ${esc(account)}</div>`;
  s += '<div class="send"></div>';
  s += glyph('send', 17, 62, 22, 20, ';opacity:.6') + `<div class="abs tool" style="left:46px;color:var(--ol-send-ink)">Send</div>` + glyph('chevron', 97, 65, 14, 14, ';opacity:.6');
  s += glyph('discard', 137, 62, 22, 20) + '<div class="abs tool" style="left:167px">Discard</div>';
  s += glyph('attach', 247.5, 62, 22, 20) + '<div class="abs tool" style="left:277.5px">Attach File</div>';
  s += glyph('loop', 378.5, 62, 22, 20) + '<div class="abs tool" style="left:408px">Loop Components</div>';
  s += glyph('more', 556.5, 65, 20, 14);
  s += '<div class="panel"></div>';
  s += `<div class="abs flabel" style="left:29px;top:116px">From:</div><div class="abs ftext" style="left:115.5px;top:116px">${esc(from)} (${esc(account)})</div>`;
  s += glyph('sun', R(794), 116, 22, 22) + `<div class="fline" style="left:74px;right:${866 - 841}px;top:143px"></div>`;
  s += `<div class="abs flabel" style="left:28.5px;top:162px">To:</div>`;
  s += `<div class="abs ftext" style="left:74px;top:162px">${to.map((n) => `<span class="chip">${esc(n)}</span>`).join(' ')}</div>`;
  s += `<div class="abs fsmall" style="left:${R(745.5)}px;top:163px">Cc</div><div class="abs fsmall" style="left:${R(774)}px;top:163px">Bcc</div>` + glyph('contact', R(813), 162, 20, 20);
  s += `<div class="fline" style="left:74px;right:${866 - 841}px;top:189px"></div>`;
  s += `<div class="abs flabel" style="left:29px;top:208.5px">Subject:</div><div class="abs ftext" style="left:115.5px;top:208.5px">${esc(subject)}</div>`;
  s += `<div class="abs fsmall" style="left:${R(758.5)}px;top:209px;font-size:13px">Importance</div>` + glyph('smallchev', R(822.5), 214, 13, 10);
  s += `<div class="fline" style="left:74px;right:${866 - 841}px;top:235px"></div>`;
  // The format bar: undo, clipboard, the font and size boxes, styles, colour, highlight, B I U, lists, indents.
  s += glyph('undo', 38, 260, 21, 22) + glyph('chevron', 65, 264, 14, 14) + glyph('clipboard', 90, 260, 20, 22) + '<i class="vbar" style="left:128px"></i>';
  s += '<i class="box" style="left:139px;width:122px"></i><div class="abs boxtext" style="left:148.5px">Aptos</div>';
  s += '<i class="box" style="left:263px;width:34px"></i><div class="abs boxtext" style="left:271.5px">12</div>';
  s += glyph('styles', 304.5, 260, 22, 22) + glyph('fontcolor', 342, 258, 20, 16) + `<i class="abs" style="left:345px;top:273px;width:14px;height:4px;background:${dark ? '#fff' : '#000'};border-radius:1px"></i>` + glyph('chevron', 373, 264, 14, 14);
  s += '<i class="box" style="left:396px;width:56px"></i>' + `<i class="abs" style="left:405px;top:259px;width:13px;height:5px;background:#e5e07a;opacity:${dark ? 0.35 : 0.9}"></i>` + glyph('highlight', 401.5, 258, 20, 25) + glyph('chevron', 433, 264, 14, 14);
  s += glyph('bold', 463, 261, 18, 20) + glyph('italic', 498.5, 261, 18, 20) + glyph('underline', 534.5, 260, 18, 23) + '<i class="vbar" style="left:572px"></i>';
  s += glyph('bullets', 590, 261, 21, 20) + glyph('chevron', 619, 264, 14, 14) + glyph('numbering', 645, 260, 22, 22) + glyph('chevron', 675, 264, 14, 14);
  s += glyph('outdent', 702, 261, 21, 20) + glyph('indent', 737, 261, 22, 20) + glyph('more', 775, 264, 20, 14);
  s += `<div class="abs quiet" style="right:${866 - R(833)}px;top:556.5px;top:${h - 43.5}px">${esc(draft)}</div>`;
  s += `<div class="body" id="olbody">${body}</div>`;
  return s + '</div>';
}

// ---------- Lasso's suggestion card (AssistBoxView), with a spreadsheet preview ----------
export const icon = (kind) => `real/icon-${kind}.png`;
export const keycap = (glyph, w, h, x, extra = '') => `<span class="kc" style="left:${x}px;width:${w}px;height:${h}px${extra}"><i></i><b></b><u></u><s>${glyph}</s></span>`;
const openIcon = '<svg viewBox="0 0 13 13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="1.2" y="1.2" width="10.6" height="10.6" rx="2.4"/><path d="M4.8 8.2 8.4 4.6M5.3 4.6h3.1v3.1"/></svg>';
const linkIcon = '<svg viewBox="0 0 13 13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M5.6 7.4a2.4 2.4 0 0 0 3.4 0l1.8-1.8a2.4 2.4 0 0 0-3.4-3.4l-.7.7"/><path d="M7.4 5.6a2.4 2.4 0 0 0-3.4 0L2.2 7.4a2.4 2.4 0 0 0 3.4 3.4l.7-.7"/></svg>';

export function cardHTML(card) {
  const ROWS = 44.5, row = card.rows[card.sel];
  let h = '<div class="shadow"></div><div class="glass"></div><div class="rim"></div>';
  h += '<div class="abs hdr">All sources</div>';
  h += `<div class="selrow" style="top:${ROWS + 72 * card.sel + 13}px"></div>`;
  card.rows.forEach((r, i) => {
    const y = ROWS + 72 * i, sel = i === card.sel;
    h += `<img class="ico" src="${icon(r.sheet.icon)}" style="left:22px;top:${y + 26}px" alt="">`;
    h += `<div class="abs lab" style="left:65px;top:${y + 24.5}px;width:${346 - 65 - 50}px">${esc(r.label)}</div>`;
    h += `<div class="abs det" style="right:${760 - 346}px;top:${y + 24}px">${esc(r.value)}</div>`;
    const crumb = [r.sheet.file, r.sheet.tab || 'P&L', r.cell].filter(Boolean).join('  ·  ');
    h += `<div class="abs crumb" style="left:65px;top:${y + 45}px;width:${sel ? 150 : 279}px">${esc(crumb)}</div>`;
    if (sel) h += `<div class="abs hint" style="left:225px;top:${y + 45}px">Choose words<span style="margin-left:7px">⇧fn →</span></div>`;
    if (i < card.rows.length - 1) h += `<div class="rsep" style="top:${ROWS + 6 + 72 * (i + 1)}px"></div>`;
  });
  h += '<div class="abs vsep"></div><div class="abs hsep" style="left:0;width:366px;top:341px"></div><div class="abs hsep" style="left:374px;width:378px;top:341px"></div>';
  if (card.scope) h += scopedFooter(card.scope);
  else {
    h += keycap('⇥', 26, 19, 18) + '<div class="abs ktitle" style="left:51px">Insert</div>';
    h += keycap('↑', 24, 19, 101) + keycap('↓', 24, 19, 129) + '<div class="abs ktitle" style="left:160px">Choose</div>';
    h += keycap('esc', 34, 19, 220) + '<div class="abs ktitle" style="left:261px">Dismiss</div>';
  }
  h += '<div class="abs close"></div>';
  h += `<img class="ico" src="${icon(row.sheet.icon)}" style="left:384px;top:32px" alt="">`;
  h += `<div class="abs fname">${esc(row.sheet.file)}</div><div class="abs fwhere">${esc([row.sheet.tab || 'P&L', row.cell].filter(Boolean).join(' · '))}</div>`;
  // A passage brings its own preview (a page with the words marked); a cell brings the table around it.
  h += row.preview ? row.preview : tableHTML(row) + `<div class="abs matched">Matched cell: &nbsp;${esc(row.sheet.tab || 'P&L')} · ${row.cell}</div>`;
  h += `<div class="btn main">${openIcon}Open file</div><div class="btn alt">${linkIcon}Share link…</div>`;
  return h;
}

// A card narrowed to one folder by ⌥Tab names it in the footer after Insert (AssistBoxView+Footer.swift):
// hints are laid left to right, 16 apart, and one that would pass the left pane's edge is left out.
let footerWidth;
function scopedFooter(scope) {
  footerWidth ??= measurer('12px -apple-system, system-ui');
  const hints = [[[['⇥', 26]], 'Insert'], [[['⌥⇥', 34]], scope], [[['↑', 24], ['↓', 24]], 'Choose'], [[['esc', 34]], 'Dismiss']];
  let h = '', x = 18;
  for (const [keys, title] of hints) {
    let caps = '', cur = x;
    for (const [glyph, w] of keys) { caps += keycap(glyph, w, 19, cur); cur += w + 4; }
    const tx = cur + 3, tw = Math.ceil(footerWidth(title)) + 1;
    if (tx + tw > 346) break;
    h += caps + `<div class="abs ktitle" style="left:${tx}px">${esc(title)}</div>`;
    x = tx + tw + 16;
  }
  return h;
}

function tableHTML(row) {
  const X = [0, 37, 153.5, 202, 249.5, 301, 358], HEAD = 56.5, RH = 27, hit = 'ABCDE'.indexOf(row.col) + 1;
  let h = '<div class="tbl">';
  h += `<div class="band" style="left:${X[hit]}px;width:${X[hit + 1] - X[hit]}px;top:0;height:${HEAD}px"></div>`;
  h += `<div class="band" style="left:0;width:358px;top:${HEAD}px;height:${RH}px"></div>`;
  for (let i = 1; i < 6; i++) h += `<div class="gl" style="left:${X[i]}px;top:0;width:.5px;height:191px"></div>`;
  for (let r = 0; r < 5; r++) h += `<div class="gl" style="left:0;top:${HEAD + RH * r}px;width:358px;height:.5px"></div>`;
  row.sheet.cols.forEach(([letter, name], i) => {
    const c = i + 1, x0 = X[c] + 8, x1 = 358 - X[c + 1] + 8.5, pos = i === 0 ? `left:${x0}px` : `right:${x1}px;text-align:right`;
    h += `<div class="c lt${c === hit ? ' hit' : ''}" style="${pos};top:7.5px">${letter}</div>`;
    h += `<div class="c hd" style="${pos};top:20.5px">${esc(name).replace('\n', '<br>')}</div>`;
  });
  row.sheet.rows.forEach((cells, r) => {
    const top = HEAD + RH * r + 6;
    h += `<div class="c rn${r === 0 ? ' hit' : ''}" style="right:${358 - 27.5}px;top:${top - 0.5}px">${cells[0]}</div>`;
    h += `<div class="c" style="left:${X[1] + 8}px;top:${top}px">${esc(cells[1])}</div>`;
    for (let c = 2; c < 6; c++) h += `<div class="c num" style="right:${358 - X[c + 1] + 8.5}px;top:${top}px">${cells[c]}</div>`;
  });
  h += `<div class="box" style="left:${X[hit]}px;width:${X[hit + 1] - X[hit]}px;top:${HEAD}px;height:${RH}px"></div>`;
  return h + '</div>';
}

// The Tab key drawn after the ghost; x is how far in it has sprung.
export function tabKey(x) {
  const k = clamp(x, -0.2, 1.2), o = clamp(k), s = 0.6 + 0.4 * clamp(k, 0, 1.2);
  if (o <= 0.002) return '';
  return `<span class="tabkey" style="opacity:${o.toFixed(3)};transform:scale(${s.toFixed(3)})"><i></i><b></b><u></u><s>⇥</s></span>`;
}

// Words Tab put in: they take the source's colour and land letter by letter, as GhostSuggestion's springs do.
export const TINT = '31, 122, 240';
export function linkedWords(text, at, t, hover = 0) {
  const ink = dark ? [255, 255, 255] : [36, 36, 36];
  const words = dark ? [98, 162, 244] : [28, 110, 216];
  const wash = dark ? [0.15, 0.23] : [0.07, 0.12];
  const since = t - at, turn = seg(since, 200, 460);
  const rgb = ink.map((v, i) => Math.round(mix(v, words[i], turn)));
  const a = seg(since, 140, 400) * mix(wash[0], wash[1], hover);
  // Each word's letters stay together and spaces stay plain text, so a long link wraps between words as text does.
  let letters = '', i = 0;
  for (const part of text.split(/( +)/)) {
    if (!part) continue;
    if (part.trim() === '') { letters += part; i += part.length; continue; }
    let word = '';
    for (const ch of part) {
      const b = seg(t - at - 16 * i, 0, 180);
      const shade = 0.5 + 0.5 * (b < 1 ? (b < 0.5 ? 2 * b * b : 1 - Math.pow(-2 * b + 2, 2) / 2) : 1);
      const lift = -kick((t - at - 16 * i) / 1000, 520, 16, -70);
      word += `<span class="gh" style="color:rgba(${rgb.join(',')},${shade.toFixed(3)});transform:translateY(${(-lift).toFixed(2)}px)">${esc(ch)}</span>`;
      i++;
    }
    letters += `<span style="white-space:nowrap">${word}</span>`;
  }
  return `<span class="pill" style="background:rgba(${TINT},${a.toFixed(3)});-webkit-box-decoration-break:clone;box-decoration-break:clone">${letters}</span>`;
}
// The ghost of what Tab would add, fading in letter by letter, with its Tab key.
export function ghost(text, at, t) {
  let h = '';
  [...text].forEach((ch, i) => {
    const o = clamp(spring((t - at - 8 * i) / 1000, 300, 30));
    h += `<span class="gh" style="color:${dark ? `rgba(255,255,255,${(0.5 * o).toFixed(3)})` : `rgba(0,0,0,${(0.5 * o).toFixed(3)})`}">${esc(ch)}</span>`;
  });
  return h + tabKey(spring((t - at) / 1000, 520, 24));
}

// ---------- the stage, the camera and the lens ----------
// size: the stage in CSS pixels (rendered at twice that). frame: the part of the screen in view, in points.
// focus: where the lens is sharp, in points, with the radii of the sharp ellipse.
export function stage({ size: [W, H], frame, focus, lens = [[0.9, 0.55, 0.95], [2.6, 0.8, 1.35], [6, 1.15, 1.9]] }) {
  const st = $('stage'), sc = $('screen');
  st.style.width = `${W}px`; st.style.height = `${H}px`;
  const s = W / frame.w;
  sc.style.transform = `translate(${(-frame.x * s).toFixed(3)}px, ${(-frame.y * s).toFixed(3)}px) scale(${s.toFixed(5)})`;
  const cx = (focus.x - frame.x) * s, cy = (focus.y - frame.y) * s, rx = focus.rx * s, ry = focus.ry * s;
  const el = $('lens');
  el.innerHTML = lens.map(([blur, from, to]) => {
    const mask = `radial-gradient(${rx.toFixed(1)}px ${ry.toFixed(1)}px at ${cx.toFixed(1)}px ${cy.toFixed(1)}px, transparent ${(from * 100).toFixed(0)}%, #000 ${(to * 100).toFixed(0)}%)`;
    return `<i style="-webkit-backdrop-filter:blur(${blur}px);backdrop-filter:blur(${blur}px);-webkit-mask-image:${mask};mask-image:${mask}"></i>`;
  }).join('');
  return { scale: s };
}

// Waits for fonts and pictures, draws the first frame and says the film is ready for render.mjs.
export function ready(render, info) {
  window.render = render;
  window.sceneInfo = info;
  const pics = [...document.images, ...['arrow', 'ibeam', 'hand'].map((k) => Object.assign(new Image(), { src: `real/cursor-${k}.png` }))];
  Promise.all([document.fonts.ready, document.fonts.load('16px Aptos'), document.fonts.load('600 16px Aptos'),
    document.fonts.load('500 14px Figtree'), document.fonts.load('600 14px Figtree'),
    ...pics.map((im) => (im.complete ? 0 : new Promise((r) => { im.onload = im.onerror = r; })))]).then(() => {
    render(Number(Q.get('t') || 0));
    window.ready = true;
  });
}

// The message being answered, as Outlook quotes it under a reply: a rule, its header and its words.
export function quoted({ from, email, sent, to, subject, lines }) {
  const row = (k, v) => `<div class="ln"><b style="font-weight:600">${k}:</b> ${esc(v)}</div>`;
  return '<div class="ln"></div><div class="ln" style="height:21px"><i style="display:block;margin-top:10px;width:520px;height:1px;background:var(--ol-line)"></i></div>'
    + row('From', `${from} <${email}>`) + row('Date', sent) + row('To', to) + row('Subject', subject)
    + '<div class="ln"></div>' + lines.map((l) => `<div class="ln">${esc(l)}</div>`).join('');
}

// Lasso's mark: the mascot facing front in one colour, its eyes cut through (MascotShape.swift's `mark`).
export const MASCOT = '<svg viewBox="7 13 86 77" fill="currentColor" fill-rule="evenodd"><g transform="matrix(.9553 -.0587 0 .9801 1.2 3)">'
  + '<path d="M33 18C37 15 42 22 50 22C58 22 63 15 67 18C71 21 72 29 74 34C78 36 82 33 85 31C89 28 92 32 90 37C87 43 80 46 75 47L75 65'
  + 'C75 78 65 86 50 86C35 86 25 78 25 65L25 47C20 46 13 43 10 37C8 32 11 28 15 31C18 33 22 36 26 34C28 29 29 21 33 18Z'
  + 'M41.5 50.8a3.3 3.3 0 0 1 3.3 3.3v9a3.3 3.3 0 0 1-6.6 0v-9a3.3 3.3 0 0 1 3.3-3.3Z'
  + 'M58.5 50.8a3.3 3.3 0 0 1 3.3 3.3v9a3.3 3.3 0 0 1-6.6 0v-9a3.3 3.3 0 0 1 3.3-3.3Z"/></g></svg>';
