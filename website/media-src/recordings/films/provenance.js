// Provenance: an email whose figures Tab put in, each still linked to its file. A click on 38.4% opens the link's
// menu (ReferenceMenu.swift): Inspect Source names the file and cell, and Change Source lists the other sources
// suggested for those words. Choosing the final actuals writes their 38.9% in place, and the link follows them.
import { $, esc, clamp, seg, spring, script, measurer, pointerAt, placePointer, outlook, linkedWords, icon, quoted, stage, ready } from '../kit.js';

const BODY_X = 41.5, LINE_TOP = 313, LINE_H = 20;
const width = measurer('16px Aptos');
const L1 = ['Q3 operating revenue was ', ['4.82'], ' million, against a budget of ', ['4.95'], '.'];
const L2A = 'Gross margin was ', L2B = ', down from 41.0% in Q2.';
const OLD = '38.4%', NEW = '38.9%';
const pill = { x: BODY_X + width(L2A), y: LINE_TOP + LINE_H };          // the phrase's left edge and its line's top
const MENU = { x: pill.x - 14, y: pill.y + LINE_H + 6, w: 300, row: 50, inset: 6 };
const rowCentre = (i) => ({ x: MENU.x + 150, y: MENU.y + MENU.inset + MENU.row * i + 25 });
const P0 = { x: 470, y: 470 };

const ACTIONS = [
  { icon: 'xlsx', title: 'Inspect Source', tag: 'Excel', sub: 'forecast_2026.xlsx · P&L · D15' },
  { sym: 'swap', title: 'Change Source', sub: '2 other sources suggested for these words' },
];
const SOURCES = [
  { icon: 'xlsx', title: OLD, tag: 'Excel', sub: 'forecast_2026.xlsx · P&L · D15', current: true },
  { icon: 'xlsx', title: NEW, tag: 'Excel', sub: 'actuals_q3_final.xlsx · P&L · D15' },
  { icon: 'pdf', title: '38.2%', tag: 'PDF', sub: 'board_pack_q3.pdf · page 4' },
];

// ---------- the script ----------
const sc = script(5), ev = sc.ev;
sc.push('pointer', { x: P0.x, y: P0.y, dur: 0 });
sc.wait(700);
sc.press('pointer', 0, { x: pill.x + width(OLD) / 2, y: pill.y + 10, dur: 760 });
sc.wait(760 + 380);
sc.press('click', 0);
const opened = sc.T;
sc.wait(1300);
sc.press('pointer', 0, { ...rowCentre(1), dur: 520 });
sc.wait(520 + 420);
sc.press('click', 0);
const paged = sc.T;
sc.wait(1500);
sc.press('pointer', 0, { ...rowCentre(1), dur: 420 });
sc.wait(420 + 520);
sc.press('click', 0);
const chosen = sc.T;
sc.wait(1500);
sc.press('pointer', 0, { x: P0.x, y: P0.y, dur: 820 });
sc.wait(820 + 1500);
const FPS = 60, LEN = Math.round(sc.T / (1000 / FPS)) * (1000 / FPS);

// ---------- the scene ----------
const SWAP = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13.2 6.2A5.4 5.4 0 0 0 3.4 4.6"/><path d="M3.1 2.3v2.6h2.6"/><path d="M2.8 9.8a5.4 5.4 0 0 0 9.8 1.6"/><path d="M12.9 13.7v-2.6h-2.6"/></svg>';
const CHECK = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m2.4 6.3 2.4 2.4 4.8-5.2"/></svg>';
$('scene').innerHTML = outlook({ w: 700, h: 700, subject: 'Q3 numbers', to: ['Board of directors'],
  body: '<div class="ln" id="l1"></div><div class="ln" id="l2"></div><div class="ln"></div><div class="ln">Best,</div><div class="ln">Alex</div>'
    + quoted({ from: 'Priya Raman', email: 'priya@riverbend.co', sent: 'Thursday, 4 December 2026 at 16:12', to: 'Alex Rivera', subject: 'Q3 numbers',
      lines: ['Hi Alex,', '', 'Could you send the board the Q3 figures before Friday?', '', 'Thanks,', 'Priya'] }) })
  + '<div class="lg" id="menu" style="opacity:0"><div id="rows"></div></div><img class="pointer" id="pointer" alt="">';
const l1 = $('l1'), l2 = $('l2'), menu = $('menu'), rows = $('rows'), pointer = $('pointer');
stage({ size: [600, 600], frame: { x: -26, y: -14, w: 600, h: 600 }, focus: { x: 250, y: 400, rx: 330, ry: 270 } });

// The first line never changes: its figures landed long ago.
l1.innerHTML = L1.map((p) => (Array.isArray(p) ? linkedWords(p[0], -1e5, 0) : esc(p))).join('');

function rowsHTML(list, hovered, pressed) {
  return list.map((r, i) => {
    const y = MENU.inset + MENU.row * i;
    let h = '';
    const a = i === pressed ? 0.14 : i === hovered ? 0.09 : r.current && hovered == null ? 0.06 : 0;
    if (a) h += `<i class="hov" style="left:${MENU.inset}px;top:${y}px;width:${MENU.w - 2 * MENU.inset}px;height:${MENU.row}px;opacity:${(a / 0.09).toFixed(2)}"></i>`;
    h += r.icon ? `<img class="abs" src="${icon(r.icon)}" style="left:${MENU.inset + 10}px;top:${y + 9}px;width:22px;height:22px" alt="">`
      : `<span class="sym" style="left:${MENU.inset + 13}px;top:${y + 12}px;width:16px;height:16px">${SWAP}</span>`;
    h += `<div class="abs t13" style="left:${MENU.inset + 42}px;top:${y + 7}px">${esc(r.title)}${r.tag ? `<span class="tag">${r.tag}</span>` : ''}</div>`;
    h += `<div class="abs t11" style="left:${MENU.inset + 42}px;top:${y + 26}px">${esc(r.sub)}</div>`;
    if (r.current) h += `<span class="sym" style="left:${MENU.w - MENU.inset - 12 - 11}px;top:${y + 19.5}px;width:11px;height:11px;color:var(--label)">${CHECK}</span>`;
    return h;
  }).join('');
}

const target = (p) => ({ x: p.x, y: p.y });
let rowsKey = '';
function render(t) {
  t = ((t % LEN) + LEN) % LEN;
  const pointerEv = ev.filter((e) => e.k === 'pointer' && e.t <= t);
  let pt = null;
  for (const e of pointerEv) pt = { ...e, from: pt ? pointerAt(pt, e.t, target) : { x: e.x, y: e.y } };
  const p = pointerAt(pt, t, target);

  // The phrase: hovered, then rewritten with the chosen source's words, which land as Tab's do.
  const overPill = p.x > pill.x - 3 && p.x < pill.x + width(NEW) + 3 && p.y > pill.y && p.y < pill.y + LINE_H;
  const hover = t < chosen && t > opened - 200 ? 1 : overPill ? 1 : 0;
  const value = t >= chosen ? linkedWords(NEW, chosen, t, hover) : linkedWords(OLD, -1e5, t, hover);
  l2.innerHTML = esc(L2A) + value + esc(L2B);

  // The menu: drops from the phrase's line on the click, cross-fades to the sources page, and fades on a choice.
  const shown = t >= opened && t < chosen + 260;
  if (shown) {
    const drop = spring((t - opened) / 1000, 520, 34);
    const gone = seg(t, chosen + 60, chosen + 240);
    const toSources = t >= paged;
    const grow = toSources ? spring((t - paged) / 1000, 420, 34) : 0;
    const h = MENU.inset * 2 + MENU.row * (2 + grow);
    const list = toSources ? SOURCES : ACTIONS;
    const clicks = ev.filter((e) => e.k === 'click' && e.t <= t);
    const lastClick = clicks[clicks.length - 1];
    const pressed = lastClick && t - lastClick.t < 140 && lastClick.t > opened ? (lastClick.t === paged ? 1 : 1) : null;
    const local = { x: p.x - MENU.x, y: p.y - MENU.y };
    let hovered = null;
    if (local.x > MENU.inset && local.x < MENU.w - MENU.inset) {
      const i = Math.floor((local.y - MENU.inset) / MENU.row);
      if (i >= 0 && i < list.length && local.y > MENU.inset) hovered = i;
    }
    const pressing = t >= chosen ? 1 : pressed;
    const key = `${toSources}:${hovered}:${pressing}`;
    if (key !== rowsKey) { rows.innerHTML = rowsHTML(list, hovered, pressing); rowsKey = key; }
    rows.style.opacity = toSources ? clamp(seg(t, paged, paged + 160)).toFixed(3) : 1;
    Object.assign(menu.style, { left: `${MENU.x}px`, top: `${MENU.y}px`, width: `${MENU.w}px`, height: `${h.toFixed(2)}px`,
      opacity: (clamp(drop * 1.4) * (1 - gone)).toFixed(3),
      transform: `translateY(${(-6 * (1 - clamp(drop))).toFixed(2)}px) scale(${(0.94 + 0.06 * drop).toFixed(4)})`, transformOrigin: '50% 0' });
  } else menu.style.opacity = 0;

  placePointer(pointer, p, 'arrow');
}

ready(render, { len: LEN, fps: FPS, frames: Math.round(LEN / (1000 / FPS)), size: [600, 600], poster: paged + 1200,
  moments: { opened, paged, chosen } });
