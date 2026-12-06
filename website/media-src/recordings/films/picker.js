// The picker: in a reply, "Q3 operating rev" brings up the card with the forecast's revenue row. fn+Tab turns the
// card into the sheet picker (SheetPickerView, 720 x 560) with that row highlighted; a drag adds gross margin as a
// second highlight, and Tab pastes a picture of the highlighted cells, with their header and source, in place
// of the typed words.
import { $, esc, clamp, seg, mix, spring, script, measurer, pointerAt, placePointer, caretOn, outlook, cardHTML, ghost,
  icon, quoted, stage, ready } from '../kit.js';

const BODY_X = 41.5, LINE_TOP = 313, LINE_H = 20;
const width = measurer('16px Aptos');
const cellW = measurer('12px -apple-system');
const L1 = 'Hi Priya, here are the Q3 figures:';
const TYPED = 'Q3 operating rev';

const forecast = {
  file: 'forecast_2026.xlsx', icon: 'xlsx',
  cols: [['A', 'EUR M'], ['B', 'Q1'], ['C', 'Q2'], ['D', 'Q3\nactual'], ['E', 'Q3\nbudget']],
  rows: [[12, 'Operating revenue', '4.31', '4.58', '4.82', '4.95'], [13, 'Cost of goods sold', '2.62', '2.7', '2.97', '2.99'],
    [14, 'Gross profit', '1.69', '1.88', '1.85', '1.96'], [15, 'Gross margin', '39.2%', '41.0%', '38.4%', '39.6%'],
    [16, 'Operating expenses', '1.12', '1.15', '1.21', '1.18']],
};
const rowsOffered = [
  { sheet: forecast, label: 'Operating revenue · Q3 actual', value: '4.82', col: 'D', cell: 'D12', ghost: '4.82' },
  { sheet: forecast, label: 'Operating revenue · Q3 budget', value: '4.95', col: 'E', cell: 'E12', ghost: '4.95' },
  { sheet: { ...forecast, file: 'actuals_2025.xlsx' }, label: 'Operating revenue · Q3', value: '4.12', col: 'D', cell: 'D12', ghost: '4.12' },
];

// The sheet as the picker shows it: Excel's numbers and letters, the header row 10.
const SHEET = [
  [10, ['EUR M', 'Q1', 'Q2', 'Q3 actual', 'Q3 budget']], [11, ['', '', '', '', '']],
  [12, ['Operating revenue', '4.31', '4.58', '4.82', '4.95']], [13, ['Cost of goods sold', '2.62', '2.70', '2.97', '2.99']],
  [14, ['Gross profit', '1.69', '1.88', '1.85', '1.96']], [15, ['Gross margin', '39.2%', '41.0%', '38.4%', '39.6%']],
  [16, ['Operating expenses', '1.12', '1.15', '1.21', '1.18']], [17, ['EBITDA', '0.57', '0.73', '0.64', '0.78']],
  [18, ['Headcount', '41', '43', '46', '45']], [19, ['', '', '', '', '']], [20, ['', '', '', '', '']],
];
const ROW_H = 22, HEAD_H = 22, RN_W = 46, COLS = [150, 72, 72, 82, 84], MARGIN = 18, TOP = 56;
const colX = (c) => RN_W + COLS.slice(0, c).reduce((a, b) => a + b, 0);
const rowY = (n) => HEAD_H + ROW_H * SHEET.findIndex(([k]) => k === n);

// ---------- the script ----------
const sc = script(9), ev = sc.ev;
sc.wait(600);
sc.type(TYPED);
sc.press('card', 180, { rows: rowsOffered });
const carded = sc.T;
sc.press('fntab', 1250);
const picked = sc.T;
sc.wait(900);
// The drag across gross margin, from A15 to E15, in the picker's own points (set once the picker's place is known).
sc.press('pointer', 0, { to: 'A15', dur: 640 });
sc.wait(640 + 200);
sc.press('down', 0);
const dragAt = sc.T;
sc.press('pointer', 0, { to: 'E15', dur: 700 });
sc.wait(700 + 120);
sc.press('up', 0);
const dropped = sc.T;
sc.wait(1100);
sc.press('tab', 0);
const pasted = sc.T;
sc.wait(3000);
const FPS = 60, LEN = Math.round(sc.T / (1000 / FPS)) * (1000 / FPS);

// ---------- the scene ----------
$('scene').innerHTML = outlook({ w: 700, h: 700, subject: 'Re: Q3 figures', to: ['Priya Raman'],
  body: `<div class="ln">${esc(L1)}</div><div class="ln" id="line"></div><div class="ln" id="gap"></div><div class="ln">Best,</div><div class="ln">Alex</div>`
    + quoted({ from: 'Priya Raman', email: 'priya@riverbend.co', sent: 'Thursday, 4 December 2026 at 16:12', to: 'Alex Rivera', subject: 'Q3 figures',
      lines: ['Hi Alex,', '', 'Could you send me revenue and margin for Q3?', '', 'Thanks,', 'Priya'] }) })
  + '<div class="card" id="card"></div><div class="lg" id="picker" style="opacity:0;border-radius:18px;overflow:hidden"></div><img class="pointer" id="pointer" alt="">';
const line = $('line'), card = $('card'), picker = $('picker'), pointer = $('pointer'), body = $('olbody');
stage({ size: [600, 600], frame: { x: -26, y: 6, w: 600, h: 600 }, focus: { x: 250, y: 450, rx: 360, ry: 300 } });

const caretX = BODY_X + width(TYPED);
const CARD = { x: caretX - 171, y: LINE_TOP + 2 * LINE_H + 1.5 };
const PICK = { x: CARD.x, y: CARD.y + 12, w: 720, h: 560 };
const GRID = { x: PICK.x + MARGIN, y: PICK.y + TOP };
const cellAt = (name) => {
  const c = 'ABCDE'.indexOf(name[0]), n = Number(name.slice(1));
  return { x: GRID.x + colX(c) + (c === 0 ? 14 : COLS[c] - 16), y: GRID.y + rowY(n) + ROW_H / 2 };
};
const target = (p) => (p.to ? cellAt(p.to) : { x: p.x, y: p.y });

function gridHTML(highlights) {
  const total = colX(5);
  let h = `<div style="position:absolute;left:${MARGIN}px;top:${TOP}px;width:${PICK.w - 2 * MARGIN}px;height:${PICK.h - TOP - 64}px;border-radius:8px;overflow:hidden;background:var(--sheet-bg)">`;
  // Header shade, letters and numbers, with the highlighted ones marked.
  const marked = (fn) => highlights.some(fn);
  h += `<i style="position:absolute;left:0;top:0;right:0;height:${HEAD_H}px;background:var(--sheet-shade)"></i><i style="position:absolute;left:0;top:0;bottom:0;width:${RN_W}px;background:var(--sheet-shade)"></i>`;
  'ABCDE'.split('').forEach((L, c) => {
    if (marked((r) => r.left <= c && c <= r.right)) h += `<i style="position:absolute;left:${colX(c)}px;top:0;width:${COLS[c]}px;height:${HEAD_H}px;background:rgba(10,132,255,.18)"></i>`;
    h += `<span class="sys" style="left:${colX(c) + 6}px;top:4px;font-size:11px;color:var(--second)">${L}</span>`;
  });
  SHEET.forEach(([n, cells], i) => {
    const y = HEAD_H + ROW_H * i;
    if (marked((r) => r.top <= n && n <= r.bottom)) h += `<i style="position:absolute;left:0;top:${y}px;width:${RN_W}px;height:${ROW_H}px;background:rgba(10,132,255,.18)"></i>`;
    h += `<span class="sys" style="right:${PICK.w - 2 * MARGIN - RN_W + 6}px;top:${y + 4}px;font-size:11px;color:var(--second)">${n}</span>`;
    h += `<i style="position:absolute;left:${RN_W}px;width:${total - RN_W}px;top:${y + ROW_H - 0.5}px;height:.5px;background:var(--sheet-line)"></i>`;
    cells.forEach((v, c) => {
      if (!v) return;
      const head = n === 10, right = c > 0;
      const x = right ? `left:${colX(c) + COLS[c] - 6 - cellW(v)}px` : `left:${colX(c) + 6}px`;
      h += `<span class="sys" style="${x};top:${y + 3.5}px;font:${head ? 600 : 400} 12px/15px -apple-system,system-ui;color:var(--label)">${esc(v)}</span>`;
    });
  });
  for (let c = 0; c <= 5; c++) h += `<i style="position:absolute;left:${colX(c) - 0.5}px;top:0;width:.5px;height:${HEAD_H + ROW_H * SHEET.length}px;background:var(--sheet-line)"></i>`;
  h += `<i style="position:absolute;left:0;right:0;top:${HEAD_H - 0.5}px;height:.5px;background:var(--sheet-line)"></i>`;
  // The highlights: a wash, an outline and a numbered badge, in the accent colour.
  highlights.forEach((r, i) => {
    const x = colX(r.left), y = HEAD_H + ROW_H * SHEET.findIndex(([k]) => k === r.top), w = colX(r.right + 1) - x, hh = ROW_H * (r.bottom - r.top + 1);
    h += `<i style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${hh}px;background:rgba(10,132,255,.22);box-shadow:inset 0 0 0 1.5px #0a84ff;opacity:${r.o ?? 1}"></i>`;
    h += `<span class="sys" style="left:${x + w - 9}px;top:${y - 7}px;width:16px;height:16px;border-radius:8px;background:#0a84ff;color:#fff;font:700 9px/16px -apple-system;text-align:center;opacity:${r.o ?? 1}">${i + 1}</span>`;
  });
  return h + '</div>';
}

function pickerHTML(highlights) {
  const hint = highlights.length < 2 ? 'Drag to highlight cells · Esc goes back' : 'Drag again to add cells · ⌘Z removes the last · Tab inserts a picture';
  let h = `<img class="abs" src="${icon('xlsx')}" style="left:${MARGIN}px;top:12px;width:32px;height:32px" alt="">`;
  h += `<div class="abs" style="left:${MARGIN + 44}px;top:11px;font:600 13px/18px -apple-system,system-ui">forecast_2026.xlsx</div>`;
  h += `<div class="abs t11" style="left:${MARGIN + 44}px;top:29px;font-size:11.5px">${esc(hint)}</div>`;
  h += `<div class="abs" style="left:${PICK.w - MARGIN - 38 - 120}px;top:12px;height:30px;padding:0 12px;border-radius:15px;background:var(--btn);font:500 12.5px/30px -apple-system">P&amp;L ⌄</div>`;
  return h + gridHTML(highlights);
}

// The picture Tab pastes: white paper, the header in grey, rules, and the source under it (SheetPicture.swift).
function pictureHTML(o, at, t) {
  const rows = [SHEET[0][1], SHEET[2][1], SHEET[5][1]];
  const W = [130, 46, 46, 70, 74];
  let h = `<span style="display:inline-block;vertical-align:top;margin-top:2px;opacity:${o};transform:translateY(${(6 * (1 - o)).toFixed(2)}px);background:#fff;color:#1a1a1a;border:.5px solid #ccc;font:12px/22px -apple-system,system-ui;white-space:nowrap">`;
  rows.forEach((r, i) => {
    h += `<span style="display:flex;${i === 0 ? 'background:#ededed;font-weight:600;' : ''}${i < rows.length - 1 ? 'border-bottom:.5px solid #ccc' : ''}">`;
    r.forEach((v, c) => { h += `<span style="width:${W[c]}px;padding:0 6px;box-sizing:border-box;${c ? 'text-align:right;border-left:.5px solid #ccc' : ''}">${esc(v)}</span>`; });
    h += '</span>';
  });
  h += `<span style="display:block;padding:3px 6px 4px;font-size:10.5px;line-height:14px;color:#6b6b6b;border-top:.5px solid #ccc">forecast_2026.xlsx · P&amp;L!A12:E12, A15:E15</span>`;
  return h + '</span>';
}

let cardKey = '', pickKey = '';
function render(t) {
  t = ((t % LEN) + LEN) % LEN;
  const chars = ev.filter((e) => e.k === 'ch' && e.t <= t).length;
  const lastKey = ev.filter((e) => e.k === 'ch' && e.t <= t).pop();
  const typedAt = lastKey ? lastKey.t : -1e9;

  // The line: what was typed, its ghost while the card is up, then the picture in its place.
  let h = '';
  if (t < pasted) {
    h = esc(TYPED.slice(0, chars));
    const caretShown = t < picked ? caretOn(t, typedAt) : false;
    h += `<span class="caret" style="opacity:${caretShown ? 1 : 0}"></span>`;
    if (t >= carded && t < picked) h += ghost('4.82', carded, t);
    line.style.height = '20px';
  } else {
    const o = clamp(spring((t - pasted - 60) / 1000, 300, 28));
    h = pictureHTML(o.toFixed(3), pasted, t) + `<span class="caret" style="opacity:${caretOn(t, pasted) ? 1 : 0};vertical-align:bottom"></span>`;
    line.style.height = `${mix(20, 3 * 22 + 1 + 21 + 6, clamp(spring((t - pasted) / 1000, 420, 34)))}px`;
  }
  line.innerHTML = h;

  // The card, and the picker it turns into: the glass grows from the card to the picker's size.
  const cardOn = t >= carded && t < picked + 120;
  if (cardOn) {
    const key = 'c';
    if (key !== cardKey) { card.innerHTML = cardHTML({ rows: rowsOffered, sel: 0 }); cardKey = key; }
    card.style.left = `${CARD.x}px`; card.style.top = `${CARD.y}px`;
    card.style.opacity = (seg(t, carded, carded + 90) * (1 - seg(t, picked, picked + 120))).toFixed(3);
  } else card.style.opacity = 0;

  if (t >= picked && t < pasted + 160) {
    const g = spring((t - picked) / 1000, 420, 36);
    const w = mix(760, PICK.w, g), hgt = mix(384, PICK.h, g);
    const highlights = [{ top: 12, bottom: 12, left: 0, right: 4 }];
    const down = ev.find((e) => e.k === 'down');
    if (t >= dragAt) {
      // The drag grows the second highlight a column at a time under the pointer.
      const u = seg(t, dragAt, dragAt + 700);
      const p = pointerAt({ ...ev.find((e) => e.k === 'pointer' && e.to === 'E15'), from: cellAt('A15') }, t, target);
      let right = 0;
      for (let c = 0; c < 5; c++) if (p.x - GRID.x >= colX(c)) right = c;
      highlights.push({ top: 15, bottom: 15, left: 0, right: u > 0 ? right : 0 });
    }
    const key = JSON.stringify(highlights);
    if (key !== pickKey) { picker.innerHTML = pickerHTML(highlights); pickKey = key; }
    const out = seg(t, pasted, pasted + 150);
    Object.assign(picker.style, { left: `${PICK.x}px`, top: `${PICK.y}px`, width: `${w.toFixed(2)}px`, height: `${hgt.toFixed(2)}px`,
      opacity: (clamp(seg(t, picked + 40, picked + 200)) * (1 - out)).toFixed(3) });
  } else picker.style.opacity = 0;

  // The pointer comes only for the drag, and leaves the screen still once Tab is pressed.
  const pointerEv = ev.filter((e) => e.k === 'pointer' && e.t <= t);
  if (pointerEv.length && t < pasted) {
    let pt = { k: 'pointer', t: 0, x: 470, y: 600, dur: 0 };
    for (const e of pointerEv) pt = { ...e, from: pointerAt(pt, e.t, target) };
    const p = pointerAt(pt, t, target);
    placePointer(pointer, p, 'arrow');
    pointer.style.opacity = (seg(t, pointerEv[0].t, pointerEv[0].t + 200)).toFixed(3);
  } else placePointer(pointer, null);
}

ready(render, { len: LEN, fps: FPS, frames: Math.round(LEN / (1000 / FPS)), size: [600, 600], poster: dropped + 400,
  moments: { carded, picked, dragAt, dropped, pasted } });
