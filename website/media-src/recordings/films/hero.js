// The homepage's first film: an email to the board written in Outlook. After "Q3 operating revenue was" Lasso's
// card offers 4.82 from the forecast; the arrows look at the budget and last year, Tab puts the figure in as a
// linked pill, the budget follows the same way, and the line is selected and cleared so the loop has no seam.
import { $, esc, clamp, seg, mix, spring, script, measurer, pointerAt, placePointer, caretOn, outlook, cardHTML,
  linkedWords, ghost, tabKey, stage, ready } from '../kit.js';

const W = 940, BODY_X = 41.5, LINE_TOP = 313, LINE_H = 20;
const width = measurer('16px Aptos');
const P0 = { x: 560, y: LINE_TOP + 10 };                       // where the pointer rests before and after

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

// ---------- the script ----------
const sc = script(7), ev = sc.ev;
sc.push('pointer', { x: P0.x, y: P0.y, dur: 0 });
sc.press('click', 260);
sc.wait(180);
sc.type('Q3 operating rev'); sc.type('nue');
sc.press('bs', 240); sc.press('bs', 70); sc.press('bs', 70);
sc.type('enue was ');
sc.press('card', 170, { rows: [actual, budget, prior] });
const firstCard = sc.T;
sc.press('down', 900); sc.press('down', 560); sc.press('up', 680); sc.press('up', 400);
sc.press('tab', 520);
const firstTab = sc.T;
sc.wait(220);
sc.type(' million, against a budget of ');
sc.press('card', 170, { rows: [budget, actual, prior] });
const secondCard = sc.T;
sc.press('tab', 760);
sc.wait(120);
sc.type(' million.');
sc.wait(600);
sc.press('pointer', 0, { to: 'pill', dur: 720 });
sc.wait(720 + 420);
sc.press('pointer', 0, { x: BODY_X + 3, y: LINE_TOP + 10, dur: 430 });
sc.wait(430 + 120);
sc.press('click', 0); sc.press('click2', 95); sc.press('click3', 95);
const selected = sc.T;
sc.press('del', 420);
sc.wait(240);
sc.press('pointer', 0, { x: P0.x, y: P0.y, dur: 760 });
sc.wait(760 + 260);
const FPS = 60, LEN = Math.round(sc.T / (1000 / FPS)) * (1000 / FPS);

function stateAt(t) {
  const st = { segs: [{ text: '' }], caret: 'end', card: null, ghost: null, select: null, typedAt: -1e9, clickAt: -1e9, cards: [], pointer: null };
  const plain = () => { const last = st.segs[st.segs.length - 1]; if (last.link) st.segs.push({ text: '' }); return st.segs[st.segs.length - 1]; };
  const lineText = () => st.segs.map((s) => s.text).join('');
  for (const e of ev) {
    if (e.t > t) break;
    if (e.k === 'ch') { plain().text += e.ch; st.typedAt = e.t; st.caret = 'end'; }
    else if (e.k === 'bs') { const p = plain(); p.text = p.text.slice(0, -1); st.typedAt = e.t; }
    else if (e.k === 'card') {
      st.card = { rows: e.rows, sel: 0, at: e.t, x: BODY_X + width(lineText()), closeAt: null };
      st.cards.push(st.card);
      st.ghost = { text: e.rows[0].ghost, at: e.t };
    } else if (e.k === 'down' || e.k === 'up') {
      st.card.sel = clamp(st.card.sel + (e.k === 'down' ? 1 : -1), 0, st.card.rows.length - 1);
      st.ghost = { text: st.card.rows[st.card.sel].ghost, at: e.t };
    } else if (e.k === 'tab') {
      st.segs.push({ text: st.card.rows[st.card.sel].ghost, link: { at: e.t } });
      st.card.closeAt = e.t; st.card = null;
      st.ghost = { ...st.ghost, acceptedAt: e.t };
      st.typedAt = e.t;
    } else if (e.k === 'pointer') st.pointer = { ...e, from: st.pointer ? pointerAt(st.pointer, e.t, target) : { x: e.x, y: e.y } };
    else if (e.k === 'click') { st.caret = st.pointer && st.pointer.x < BODY_X + 10 ? 'start' : 'end'; st.select = null; st.clickAt = e.t; }
    else if (e.k === 'click2') st.select = { word: true };
    else if (e.k === 'click3') st.select = { line: true };
    else if (e.k === 'del') { st.segs = [{ text: '' }]; st.select = null; st.caret = 'end'; st.typedAt = e.t; }
  }
  if (st.ghost?.acceptedAt != null && t - st.ghost.acceptedAt > 700) st.ghost = null;
  st.text = lineText();
  return st;
}
const pillCentre = () => ({ x: BODY_X + width('Q3 operating revenue was ') + width('4.82') / 2, y: LINE_TOP + 10 });
const target = (p) => (p.to === 'pill' ? pillCentre() : { x: p.x, y: p.y });
function pillHover(t) {
  const p = ev.find((e) => e.k === 'pointer' && e.to === 'pill');
  return seg(t, p.t + p.dur - 120, p.t + p.dur + 60) * (1 - seg(t, p.t + p.dur + 560, p.t + p.dur + 700));
}

// ---------- the scene ----------
$('scene').innerHTML = outlook({ w: W, h: 680, subject: 'Q3 numbers', to: ['Board of directors'],
  body: '<div class="sel-band" id="selband"></div><div class="ln" id="line"></div><div class="ln"></div><div class="ln">Best,</div><div class="ln">Alex</div>' })
  + '<div class="card" id="card"></div><img class="pointer" id="pointer" alt="">';
const card = $('card'), pointer = $('pointer'), selband = $('selband'), line = $('line');
stage({ size: [1000, 625], frame: { x: -44, y: -18, w: 1050, h: 656.25 }, focus: { x: 300, y: 350, rx: 420, ry: 330 } });

let cardKey = '';
function render(t) {
  t = ((t % LEN) + LEN) % LEN;
  const st = stateAt(t);
  let h = '';
  st.segs.forEach((s, i) => { h += s.link ? linkedWords(s.text, s.link.at, t, i === 1 ? pillHover(t) : 0) : esc(s.text); });
  const caret = `<span class="caret" style="opacity:${!st.select && caretOn(t, st.typedAt, st.clickAt) ? 1 : 0}"></span>`;
  h = st.caret === 'start' ? caret + h : h + caret;
  if (st.ghost && st.ghost.acceptedAt == null) h += ghost(st.ghost.text, st.ghost.at, t);
  else if (st.ghost) h += tabKey(1 - spring((t - st.ghost.acceptedAt) / 1000, 520, 24, 9));
  line.innerHTML = h;

  // The card shows at once and goes in a blink, as its window does.
  const shown = st.cards.filter((c) => t < (c.closeAt ?? Infinity) + 130).pop();
  if (shown) {
    const key = shown.at + ':' + shown.sel;
    if (key !== cardKey) { card.innerHTML = cardHTML(shown); cardKey = key; }
    card.style.opacity = (seg(t, shown.at, shown.at + 90) * (shown.closeAt == null ? 1 : 1 - seg(t, shown.closeAt, shown.closeAt + 120))).toFixed(3);
    card.style.left = `${shown.x - 171}px`;
    card.style.top = `${LINE_TOP + LINE_H + 1.5}px`;
  } else card.style.opacity = 0;

  if (st.select?.line) { selband.style.opacity = 1; selband.style.width = `${width(st.text) + 4}px`; }
  else if (st.select?.word) { selband.style.opacity = 1; selband.style.width = `${width('Q3')}px`; }
  else selband.style.opacity = 0;

  // The pointer hides once keys are pressed and shows again when the mouse moves.
  const last = ev.filter((e) => e.k === 'pointer' && e.t <= t).pop();
  const keysSince = ev.some((e) => e.t <= t && e.t > (last ? last.t : 0) && ['ch', 'bs', 'down', 'up', 'tab', 'del'].includes(e.k));
  placePointer(pointer, st.pointer && !keysSince ? pointerAt(st.pointer, t, target) : null, pillHover(t) > 0.5 ? 'arrow' : 'ibeam');
}

ready(render, { len: LEN, fps: FPS, frames: Math.round(LEN / (1000 / FPS)), size: [1000, 625], poster: firstCard + 700,
  moments: { firstCard, firstTab, secondCard, selected } });
