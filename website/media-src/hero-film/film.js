// The hero film's timeline and drawing. Every frame is a pure function of t (ms), so render.mjs can step it
// and the clip comes out the same each time. Sizes are the Mac's points (see film.css).
const Q = new URLSearchParams(location.search);
const theme = Q.get('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
document.documentElement.dataset.theme = theme;
const $ = (id) => document.getElementById(id);
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const seg = (t, a, b) => clamp((t - a) / (b - a));
const inOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const mix = (a, b, u) => a + (b - a) * u;

// A spring from 0 to 1 (mass 1), released at time s seconds; v0 is its starting speed.
function spring(s, k, c, v0 = 0) {
  if (s <= 0) return 0;
  const w = Math.sqrt(k), z = c / (2 * w);
  if (z < 1) {
    const wd = w * Math.sqrt(1 - z * z);
    return 1 + Math.exp(-z * w * s) * (-Math.cos(wd * s) + ((v0 - z * w) / wd) * Math.sin(wd * s));
  }
  return 1 + (-1 + (v0 - w) * s) * Math.exp(-w * s);
}
// A spring at rest at 0 kicked with speed v: how far it is from rest.
function kick(s, k, c, v) {
  if (s <= 0) return 0;
  const w = Math.sqrt(k), z = c / (2 * w), wd = w * Math.sqrt(1 - z * z);
  return (v / wd) * Math.exp(-z * w * s) * Math.sin(wd * s);
}

// ---------- the measure of a line of TextEdit text (Helvetica 16) ----------
const measurer = $('measure');
const widths = new Map();
function width(text) {
  if (!widths.has(text)) { measurer.textContent = text; widths.set(text, measurer.getBoundingClientRect().width); }
  return widths.get(text);
}

// ---------- geometry ----------
const DOC_X = 69, LINE_TOP = 154 + 25.3 + 18.4 * 3, LINE_H = 18.4;
const P0 = { x: 452, y: LINE_TOP + 9 };                       // where the pointer rests before and after
const TINT = '31, 122, 240';                                   // the Finance folder's colour, DirectoryColorPreferences' blue

// ---------- what the card offers ----------
const forecast = {
  file: 'forecast_2026.xlsx', icon: 'xlsx',
  cols: [['A', 'EUR M'], ['B', 'Q1'], ['C', 'Q2'], ['D', 'Q3\nactual'], ['E', 'Q3\nbudget']],
  rows: [[12, 'Operating revenue', '4.31', '4.58', '4.82', '4.95'], [13, 'Cost of goods sold', '2.62', '2.7', '2.97', '2.99'],
    [14, 'Gross profit', '1.69', '1.88', '1.85', '1.96'], [15, 'Gross margin', '39.2%', '41.0%', '38.4%', '39.6%'],
    [16, 'Operating expenses', '1.12', '1.15', '1.21', '1.18']],
};
const lastYear = {
  file: 'actuals_2025.xlsx', icon: 'xlsx',
  cols: [['A', 'EUR M'], ['B', 'Q1'], ['C', 'Q2'], ['D', 'Q3'], ['E', 'Q4']],
  rows: [[12, 'Operating revenue', '3.71', '3.94', '4.12', '4.40'], [13, 'Cost of goods sold', '2.31', '2.40', '2.52', '2.66'],
    [14, 'Gross profit', '1.40', '1.54', '1.60', '1.74'], [15, 'Gross margin', '37.7%', '39.1%', '38.8%', '39.5%'],
    [16, 'Operating expenses', '1.02', '1.05', '1.09', '1.13']],
};
const S = (sheet, label, value, col) => ({ sheet, label, value, col, cell: `${col}12`, ghost: value });
const actual = S(forecast, 'Operating revenue · Q3 actual', '4.82', 'D');
const budget = S(forecast, 'Operating revenue · Q3 budget', '4.95', 'E');
const prior = S(lastYear, 'Operating revenue · Q3', '4.12', 'D');

// ---------- the script: a person typing, choosing and pressing Tab ----------
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const ev = [];
let T = 0;
const wait = (ms) => { T += ms; };
const push = (k, extra = {}) => ev.push({ t: T, k, ...extra });
function type(text) {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i], prev = text[i - 1];
    let d = 50 + rnd() * 40;
    if (prev === ' ') d += 25 + rnd() * 55;
    if (/[0-9.,]/.test(ch)) d += 28;
    if (/[A-Z]/.test(ch)) d += 55;
    T += d;
    push('ch', { ch });
  }
}
function press(k, gap, extra) { wait(gap); push(k, extra); }

push('pointer', { x: P0.x, y: P0.y, dur: 0 });
press('click', 260);
wait(180);
type('Q3 operating rev'); type('nue');
press('bs', 240); press('bs', 70); press('bs', 70);
type('enue was ');
press('card', 170, { rows: [actual, budget, prior] });
const firstCard = T;
press('down', 900);
press('down', 560);
press('up', 680);
press('up', 400);
press('tab', 520);
const firstTab = T;
wait(220);
type(' million, against a budget of ');
press('card', 170, { rows: [budget, actual, prior] });
const secondCard = T;
press('tab', 760);
wait(120);
type(' million.');
wait(600);
const pointerBack = T;
press('pointer', 0, { to: 'pill', dur: 720 });
wait(720 + 420);
press('pointer', 0, { x: DOC_X + 3, y: LINE_TOP + 9, dur: 430 });
wait(430 + 120);
press('click', 0); press('click2', 95); press('click3', 95);
const selected = T;
press('del', 420);
wait(240);
press('pointer', 0, { x: P0.x, y: P0.y, dur: 760 });
wait(760 + 260);
const FPS = 60;
const LEN = Math.round(T / (1000 / FPS)) * (1000 / FPS);

// ---------- the state of the screen at time t ----------
function stateAt(t) {
  const st = { segs: [{ text: '' }], caret: 'end', card: null, ghost: null, select: null, typedAt: -1e9, cards: [], pointer: null, keys: [] };
  const plain = () => { const last = st.segs[st.segs.length - 1]; if (last.link) st.segs.push({ text: '' }); return st.segs[st.segs.length - 1]; };
  const lineText = () => st.segs.map((s) => s.text).join('');
  for (const e of ev) {
    if (e.t > t) break;
    if (e.k === 'ch') { plain().text += e.ch; st.typedAt = e.t; st.caret = 'end'; }
    else if (e.k === 'bs') { const p = plain(); p.text = p.text.slice(0, -1); st.typedAt = e.t; }
    else if (e.k === 'card') {
      st.card = { rows: e.rows, sel: 0, at: e.t, x: DOC_X + width(lineText()), closeAt: null };
      st.cards.push(st.card);
      st.ghost = { text: e.rows[0].ghost, at: e.t };
    } else if (e.k === 'down' || e.k === 'up') {
      st.card.sel = clamp(st.card.sel + (e.k === 'down' ? 1 : -1), 0, st.card.rows.length - 1);
      st.ghost = { text: st.card.rows[st.card.sel].ghost, at: e.t };
      st.keys.push({ t: e.t, glyph: e.k === 'down' ? '↓' : '↑' });
    } else if (e.k === 'tab') {
      const row = st.card.rows[st.card.sel];
      st.segs.push({ text: row.ghost, link: { at: e.t, offeredAt: st.ghost.at } });
      st.card.closeAt = e.t;
      st.card = null;
      st.ghost = { ...st.ghost, acceptedAt: e.t };
      st.typedAt = e.t;
      st.keys.push({ t: e.t, glyph: '⇥' });
    } else if (e.k === 'pointer') st.pointer = { ...e, from: st.pointer ? pointerAt(st.pointer, e.t) : { x: e.x, y: e.y } };
    else if (e.k === 'click') { st.caret = st.pointer && st.pointer.x < DOC_X + 10 ? 'start' : 'end'; st.select = null; st.clickAt = e.t; }
    else if (e.k === 'click2') st.select = { word: true, at: e.t };
    else if (e.k === 'click3') st.select = { line: true, at: e.t };
    else if (e.k === 'del') { st.segs = [{ text: '' }]; st.select = null; st.caret = 'end'; st.typedAt = e.t; st.keys.push({ t: e.t, glyph: '⌫' }); }
  }
  // A ghost that has been taken stays only while its letters land.
  if (st.ghost?.acceptedAt != null && t - st.ghost.acceptedAt > 700) st.ghost = null;
  return st;
}

// Where a pointer move puts the pointer at time t: an eased glide with a slight arc, as a hand moves it.
function pointerAt(p, t) {
  const to = p.to === 'pill' ? pillCentre() : { x: p.x, y: p.y };
  if (!p.dur) return to;
  const u = inOut(seg(t, p.t, p.t + p.dur));
  const dx = to.x - p.from.x, dy = to.y - p.from.y, len = Math.hypot(dx, dy) || 1;
  const arc = Math.sin(Math.PI * u) * Math.min(18, len * 0.08);
  return { x: mix(p.from.x, to.x, u) + (-dy / len) * arc, y: mix(p.from.y, to.y, u) + (dx / len) * arc };
}
const pillCentre = () => ({ x: DOC_X + width('Q3 operating revenue was ') + width('4.82') / 2, y: LINE_TOP + 10 });

// ---------- the camera: still at first, in on the line while it is written, out for the second figure, home again ----------
const HOME = { z: 1, cx: 560, cy: 350 }, NEAR = { z: 1.15, cx: 470, cy: 432 }, WIDE = { z: 1.03, cx: 573, cy: 468 };
const typeStart = ev.find((e) => e.k === 'ch').t;
const KEYS = [[0, HOME], [typeStart - 100, HOME], [typeStart + 1900, NEAR], [firstTab + 700, NEAR], [secondCard - 250, WIDE],
  [selected + 300, WIDE], [LEN, HOME]];
function camera(t) {
  for (let i = 1; i < KEYS.length; i++) {
    const [t1, b] = KEYS[i], [t0, a] = KEYS[i - 1];
    if (t <= t1) { const u = inOut(seg(t, t0, t1)); return { z: mix(a.z, b.z, u), cx: mix(a.cx, b.cx, u), cy: mix(a.cy, b.cy, u) }; }
  }
  return HOME;
}

// ---------- drawing ----------
const keycap = (glyph, w, h, x, extra = '') => `<span class="kc" style="left:${x}px;width:${w}px;height:${h}px${extra}"><i></i><b></b><u></u><s>${glyph}</s></span>`;
const icon = (kind) => `real/icon-${kind}.png`;
const openIcon = '<svg viewBox="0 0 13 13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="1.2" y="1.2" width="10.6" height="10.6" rx="2.4"/><path d="M4.8 8.2 8.4 4.6M5.3 4.6h3.1v3.1"/></svg>';
const linkIcon = '<svg viewBox="0 0 13 13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M5.6 7.4a2.4 2.4 0 0 0 3.4 0l1.8-1.8a2.4 2.4 0 0 0-3.4-3.4l-.7.7"/><path d="M7.4 5.6a2.4 2.4 0 0 0-3.4 0L2.2 7.4a2.4 2.4 0 0 0 3.4 3.4l.7-.7"/></svg>';

function cardHTML(card) {
  const ROWS = 44.5, row = card.rows[card.sel];
  let h = '<div class="shadow"></div><div class="glass"></div><div class="rim"></div>';
  h += '<div class="abs hdr">All sources</div>';
  h += `<div class="selrow" style="top:${ROWS + 72 * card.sel + 13}px"></div>`;
  card.rows.forEach((r, i) => {
    const y = ROWS + 72 * i, sel = i === card.sel;
    h += `<img class="ico" src="${icon(r.sheet.icon)}" style="left:22px;top:${y + 26}px" alt="">`;
    h += `<div class="abs lab" style="left:65px;top:${y + 24.5}px;width:${346 - 65 - 50}px">${esc(r.label)}</div>`;
    h += `<div class="abs det" style="right:${760 - 346}px;top:${y + 24}px">${esc(r.value)}</div>`;
    const crumb = [r.sheet.file, 'P&L', r.cell].join('  ·  ');
    h += `<div class="abs crumb" style="left:65px;top:${y + 45}px;width:${sel ? 150 : 279}px">${esc(crumb)}</div>`;
    if (sel) h += `<div class="abs hint" style="left:225px;top:${y + 45}px">Choose words<span style="margin-left:7px">⇧fn →</span></div>`;
    if (i < card.rows.length - 1) h += `<div class="rsep" style="top:${ROWS + 6 + 72 * (i + 1)}px"></div>`;
  });
  h += '<div class="abs vsep"></div><div class="abs hsep" style="left:0;width:366px;top:341px"></div><div class="abs hsep" style="left:374px;width:378px;top:341px"></div>';
  h += keycap('⇥', 26, 19, 18) + '<div class="abs ktitle" style="left:51px">Insert</div>';
  h += keycap('↑', 24, 19, 101) + keycap('↓', 24, 19, 129) + '<div class="abs ktitle" style="left:160px">Choose</div>';
  h += keycap('esc', 34, 19, 220) + '<div class="abs ktitle" style="left:261px">Dismiss</div>';
  h += '<div class="abs close"></div>';
  h += `<div class="pv"><img class="ico" src="${icon(row.sheet.icon)}" style="left:384px;top:32px" alt="">`;
  h += `<div class="abs fname">${esc(row.sheet.file)}</div><div class="abs fwhere">P&amp;L · ${row.cell}</div>`;
  h += tableHTML(row) + `<div class="abs matched">Matched cell: &nbsp;P&amp;L · ${row.cell}</div>`;
  h += `<div class="btn main">${openIcon}Open file</div><div class="btn alt">${linkIcon}Share link…</div></div>`;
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
    const c = i + 1, left = i === 0, x0 = X[c] + 8, x1 = 358 - X[c + 1] + 8.5, pos = left ? `left:${x0}px` : `right:${x1}px;text-align:right`;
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

// The line being written: plain text, linked figures as pills, the caret, and the ghost of what Tab would add.
function lineHTML(st, t) {
  let h = '';
  const ink = theme === 'dark' ? [255, 255, 255] : [0, 0, 0];
  const words = theme === 'dark' ? [98, 162, 244] : [28, 110, 216];
  const wash = theme === 'dark' ? [0.15, 0.23] : [0.07, 0.12];
  const hoverPill = pillHover(st, t);
  st.segs.forEach((s, index) => {
    if (!s.link) { h += esc(s.text); return; }
    const since = t - s.link.at;
    const turn = seg(since, 200, 460);                 // the words take the source's colour
    const rgb = ink.map((v, i) => Math.round(mix(v, words[i], turn)));
    const a = seg(since, 140, 400) * mix(wash[0], wash[1], index === 1 ? hoverPill : 0);
    let letters = '';
    [...s.text].forEach((ch, i) => {
      const at = s.link.at + 16 * i, b = seg(t - at, 0, 180);
      const shade = 0.5 + 0.5 * (b < 1 ? (b < 0.5 ? 2 * b * b : 1 - Math.pow(-2 * b + 2, 2) / 2) : 1);
      const lift = -kick((t - at) / 1000, 520, 16, -70);
      letters += `<span class="gh" style="color:rgba(${rgb.join(',')},${shade.toFixed(3)});transform:translateY(${(-lift).toFixed(2)}px)">${esc(ch)}</span>`;
    });
    h += `<span class="pill" style="background:rgba(${TINT},${a.toFixed(3)})">${letters}</span>`;
  });
  const caretShown = !st.select && caretOn(st, t);
  const caret = `<span class="caret" style="opacity:${caretShown ? 1 : 0}"></span>`;
  if (st.caret === 'start') h = caret + h; else h += caret;
  const g = st.ghost;
  if (g && g.acceptedAt == null) {
    let gh = '';
    [...g.text].forEach((ch, i) => {
      const o = clamp(spring((t - g.at - 8 * i) / 1000, 300, 30));
      gh += `<span class="gh" style="color:${theme === 'dark' ? `rgba(255,255,255,${(0.5 * o).toFixed(3)})` : `rgba(0,0,0,${(0.5 * o).toFixed(3)})`}">${esc(ch)}</span>`;
    });
    h += gh + tabKey(spring((t - g.at) / 1000, 520, 24));
  } else if (g) {
    h += tabKey(1 - spring((t - g.acceptedAt) / 1000, 520, 24, 9));
  }
  return h;
}
function tabKey(x) {
  const k = clamp(x, -0.2, 1.2), o = clamp(k), s = 0.6 + 0.4 * clamp(k, 0, 1.2);
  if (o <= 0.002) return '';
  return `<span class="tabkey" style="opacity:${o.toFixed(3)};transform:scale(${s.toFixed(3)})"><i></i><b></b><u></u><s>⇥</s></span>`;
}
// The caret holds still while keys are pressed and blinks once they stop, as AppKit's does.
function caretOn(st, t) {
  const quiet = t - Math.max(st.typedAt, st.clickAt ?? -1e9, 0);
  if (t < 1 && st.typedAt < 0) return true;
  if (quiet < 600) return true;
  return Math.floor((quiet - 600) / 530) % 2 === 1;
}
// The first pill deepens while the pointer rests on it.
function pillHover(st, t) {
  const p = ev.find((e) => e.k === 'pointer' && e.to === 'pill');
  return p ? seg(t, p.t + p.dur - 120, p.t + p.dur + 60) * (1 - seg(t, p.t + p.dur + 560, p.t + p.dur + 700)) : 0;
}

const card = $('card'), line = $('line'), pointer = $('pointer'), selband = $('selband'), hud = $('hud'), screenEl = $('screen');
$('win').src = `real/window-${theme}-edited.png`;
let cardKey = '';

function render(t) {
  t = ((t % LEN) + LEN) % LEN;
  const st = stateAt(t);
  const cam = camera(t), s = (1000 / 1120) * cam.z;
  screenEl.style.transform = `translate(${(500 - cam.cx * s).toFixed(3)}px, ${(312.5 - cam.cy * s).toFixed(3)}px) scale(${s.toFixed(5)})`;
  line.innerHTML = lineHTML(st, t);

  // The card shows at once and goes in a blink, as its window does.
  const shown = st.cards.filter((c) => t < (c.closeAt ?? Infinity) + 130).pop();
  if (shown) {
    const key = shown.at + ':' + shown.sel;
    if (key !== cardKey) { card.innerHTML = cardHTML(shown); cardKey = key; }
    const o = seg(t, shown.at, shown.at + 90) * (shown.closeAt == null ? 1 : 1 - seg(t, shown.closeAt, shown.closeAt + 120));
    card.style.opacity = o.toFixed(3);
    card.style.left = `${shown.x - 171}px`;
    card.style.top = `${LINE_TOP + LINE_H + 1.5}px`;
  } else card.style.opacity = 0;

  // A triple click selects the paragraph to the window's edge.
  selband.style.top = `${LINE_TOP}px`;
  if (st.select?.line) { selband.style.opacity = 1; selband.style.left = `${DOC_X}px`; selband.style.width = '1090px'; }
  else if (st.select?.word) { selband.style.opacity = 1; selband.style.left = `${DOC_X}px`; selband.style.width = `${width('Q3')}px`; }
  else selband.style.opacity = 0;

  // The pointer hides once keys are pressed and shows again when the mouse moves.
  const moves = ev.filter((e) => e.k === 'pointer' && e.t <= t);
  const last = moves[moves.length - 1];
  const keysSince = ev.some((e) => e.t <= t && e.t > (last ? last.t + (last.dur || 0) * 0 : 0) && ['ch', 'bs', 'down', 'up', 'tab', 'del'].includes(e.k));
  if (st.pointer && !keysSince) {
    const p = pointerAt(st.pointer, t);
    const onPill = pillHover(st, t) > 0.5;
    const img = onPill ? 'arrow' : 'ibeam';
    const spec = onPill ? { w: 28, h: 40, hx: 5, hy: 5 } : { w: 23, h: 22, hx: 12, hy: 11 };
    pointer.src = `real/cursor-${img}.png`;
    pointer.style.width = `${spec.w}px`; pointer.style.height = `${spec.h}px`;
    pointer.style.transform = `translate(${(p.x - spec.hx).toFixed(2)}px, ${(p.y - spec.hy).toFixed(2)}px)`;
    pointer.style.opacity = 1;
  } else pointer.style.opacity = 0;

  // Keys pressed, shown for a moment as a recorder shows them.
  const k = st.keys.filter((x) => t - x.t < 700).pop();
  if (k) {
    const age = (t - k.t) / 1000, pop = spring(age, 420, 26), out = seg(t - k.t, 520, 700);
    hud.innerHTML = `<span style="opacity:${(clamp(pop * 1.4) * (1 - out)).toFixed(3)};transform:translateY(${((1 - pop) * 8 + out * 4).toFixed(2)}px) scale(${(0.9 + 0.1 * pop).toFixed(3)})">${k.glyph}</span>`;
  } else hud.innerHTML = '';
}

window.render = render;
window.sceneInfo = { len: LEN, fps: FPS, frames: Math.round(LEN / (1000 / FPS)), moments: { firstCard, firstTab, secondCard, selected, pointerBack } };
const images = [...document.images, ...['xlsx'].map((k) => Object.assign(new Image(), { src: icon(k) })),
  ...['arrow', 'ibeam'].map((k) => Object.assign(new Image(), { src: `real/cursor-${k}.png` }))];
Promise.all([document.fonts.ready, ...images.map((im) => (im.complete ? 0 : new Promise((r) => { im.onload = im.onerror = r; })))]).then(() => {
  window.render(Number(Q.get('t') || 0));
  window.ready = true;
});

// ?calib=1 draws the card alone at 1:1 over the app's own picture of it, to line the two up.
if (Q.get('calib')) {
  window.render = () => {
    document.querySelector('.wall').style.display = 'none';
    $('win').style.display = 'none'; $('doc').style.display = 'none'; hud.style.display = 'none';
    screenEl.style.transform = 'none';
    card.innerHTML = cardHTML({ rows: [actual], sel: 0 });
    Object.assign(card.style, { left: '0px', top: '0px', opacity: 1 });
    const ref = Q.get('calib') === 'ref';
    card.style.visibility = ref ? 'hidden' : 'visible';
    if (ref && !$('refimg')) screenEl.insertAdjacentHTML('afterbegin', `<img id="refimg" src="../../assets/img/card/finance-0-${theme}.png" style="position:absolute;left:0;top:0;width:760px">`);
  };
}
