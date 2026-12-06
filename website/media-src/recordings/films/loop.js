// The Loop: its Recent Changes page, the sidebar folded away. A change arrives while the list is read, so it waits
// behind the "1 new change" pill (LoopNewChangesPill); a click lists it, and its row opens in place to what changed
// (LoopChangeDiffView): the facts, the cell typed into, and the cells it recalculated in a fold.
import { $, esc, clamp, seg, mix, spring, script, pointerAt, placePointer, icon, stage, ready } from '../kit.js';

const W = 900, H = 660, PAGE = { x: 10, y: 52, w: W - 20, h: H - 62 };
const COL = { pad: 20, chev: 34, time: 138, by: 178, change: 138 };
const X = { chev: COL.pad, time: COL.pad + COL.chev, by: COL.pad + COL.chev + COL.time, change: COL.pad + COL.chev + COL.time + COL.by };
X.source = X.change + COL.change;
const HEAD_H = 42, ROW_H = 60;

const ROWS = [
  ['5 Dec, 13:47', ['agent', 'ChatGPT'], 'Edited', 'xlsx', 'Income-Statement.xlsx', 'Finance · Statements'],
  ['5 Dec, 11:20', ['person', 'Priya Shah'], 'Edited', 'pdf', 'lease_unit4_signed.pdf', 'Legal · Leases'],
  ['5 Dec, 10:02', ['person', 'Lee Moreau'], 'Added', 'docx', 'Board memo Q3.docx', 'Board · 2026'],
  ['5 Dec, 09:15', ['person', 'You'], 'Edited', 'xlsx', 'bank_export_oct.xlsx', 'Finance · Bank'],
  ['4 Dec, 17:40', ['person', 'Priya Shah'], 'Renamed', 'docx', 'audit_memo_q3.docx', 'Audit · 2026'],
  ['4 Dec, 16:05', ['disk', 'This Mac'], 'Edited', 'pdf', 'Board pack Q3.pdf', 'Board · 2026'],
  ['4 Dec, 15:12', ['person', 'You'], 'Edited', 'xlsx', 'actuals_2025.xlsx', 'Finance · Forecasts'],
];
const FRESH = ['5 Dec, 14:02', ['person', 'You'], 'Edited', 'xlsx', 'forecast_2026.xlsx', 'Finance · Forecasts'];
const DOT = { Edited: '#8EC5F4', Added: '#D4F75C', Renamed: '#D7BD85', Removed: '#C96749' };
const ORBS = { You: ['#B9D6F2', '#5C7FE0'], 'Priya Shah': ['#E2D2AC', '#C96749'], 'Lee Moreau': ['#D9B8F0', '#8A5BC9'] };

// ---------- the script ----------
const sc = script(3), ev = sc.ev;
sc.push('pointer', { x: 560, y: 520, dur: 0 });
sc.wait(1300);
const pillAt = sc.T;
sc.wait(700);
const pillPos = { x: PAGE.x + PAGE.w / 2, y: PAGE.y + HEAD_H + 30 };
sc.press('pointer', 0, { x: pillPos.x - 20, y: pillPos.y + 2, dur: 760 });
sc.wait(760 + 280);
sc.press('click', 0);
const listed = sc.T;
sc.wait(1000);
const rowY = PAGE.y + HEAD_H;
sc.press('pointer', 0, { x: PAGE.x + X.time + 30, y: rowY + ROW_H / 2, dur: 640 });
sc.wait(640 + 280);
sc.press('click', 0);
const opened = sc.T;
sc.wait(1400);
const FOLD_Y = rowY + ROW_H + 4 + 52 + 119;
sc.press('pointer', 0, { x: PAGE.x + COL.pad + COL.chev + 60, y: FOLD_Y, dur: 620 });
sc.wait(620 + 260);
sc.press('click', 0);
const folded = sc.T;
sc.wait(2600);
sc.press('pointer', 0, { x: 560, y: 590, dur: 900 });
sc.wait(900 + 900);
const FPS = 60, LEN = Math.round(sc.T / (1000 / FPS)) * (1000 / FPS);

// ---------- the scene ----------
const style = document.createElement('style');
style.textContent = `
@font-face { font-family: Figtree; src: url("/figtree.ttf"); font-weight: 300 900; }
.lp { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; border-radius: 16px; overflow: hidden; font-family: Figtree, -apple-system, sans-serif;
  color: #F6F4EC; background: rgba(30, 30, 28, .86); -webkit-backdrop-filter: blur(40px) saturate(140%); backdrop-filter: blur(40px) saturate(140%);
  box-shadow: 0 30px 80px rgba(0, 0, 0, .45), 0 8px 24px rgba(0, 0, 0, .25), 0 0 0 .5px rgba(0, 0, 0, .6), inset 0 0 0 .5px rgba(255, 255, 255, .14); }
.lp .a { position: absolute; white-space: nowrap; }
.lp .page { position: absolute; left: ${PAGE.x}px; top: ${PAGE.y}px; width: ${PAGE.w}px; height: ${PAGE.h}px; border-radius: 12px; background: #0B0B0A; overflow: hidden;
  box-shadow: inset 0 0 0 .5px rgba(246, 244, 236, .08); }
.lp .ink2 { color: rgba(246, 244, 236, .64); } .lp .ink3 { color: rgba(246, 244, 236, .42); }
.lp .row { position: absolute; left: 0; right: 0; height: ${ROW_H}px; box-shadow: inset 0 1px 0 rgba(246, 244, 236, .065); }
.lp .orb { position: absolute; width: 24px; height: 24px; border-radius: 50%; }
.lp .t135 { font-size: 13.5px; line-height: 18px; font-variant-numeric: tabular-nums; }
.lp .box { position: absolute; border-radius: 10px; background: #151513; box-shadow: inset 0 0 0 1px rgba(246, 244, 236, .065); overflow: hidden; }
.lp .rule { position: absolute; left: 0; right: 0; height: 1px; background: rgba(246, 244, 236, .065); }
.lp .pillnew { position: absolute; height: 34px; padding: 0 16px; border-radius: 17px; background: #8EC5F4; color: #0B1A28; display: flex; align-items: center; gap: 7px;
  font: 500 13px/1 Figtree; box-shadow: 0 6px 14px rgba(0, 0, 0, .45); transform-origin: 50% 50%; }
`;
document.head.append(style);
$('scene').innerHTML = `<div class="lp" id="lp"></div><img class="pointer" id="pointer" alt="">`;
const lp = $('lp'), pointer = $('pointer');
// Square for the pages that show it in a square card; loop-wide.js asks for the homepage's 2:1 band, the window's width.
const WIDE = globalThis.wideLoop === true, SIZE = WIDE ? [1440, 720] : [600, 600];
stage(WIDE ? { size: SIZE, frame: { x: -22, y: -12, w: 944, h: 472 }, focus: { x: 440, y: 250, rx: 640, ry: 340 } }
  : { size: SIZE, frame: { x: -26, y: -14, w: 640, h: 640 }, focus: { x: 300, y: 330, rx: 430, ry: 360 } });

const CHEV = (open, c) => `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="transform:rotate(${open}deg)"><path d="m9 18 6-6-6-6"/></svg>`;
function who([kind, name], x, y) {
  let mark;
  if (kind === 'person') { const [a, b] = ORBS[name]; mark = `<i class="orb" style="left:0;top:0;background:radial-gradient(9px 9px at 32% 28%,rgba(255,255,255,.45),transparent),linear-gradient(135deg,${a},${b})"></i>`; }
  else if (kind === 'agent') mark = '<i class="orb" style="left:0;top:0;background:#0f0f0f;box-shadow:inset 0 0 0 1px rgba(246,244,236,.11)"><i style="position:absolute;inset:5px;background:#F6F4EC;-webkit-mask:url(/app-glyphs/chatgpt.png) center/contain no-repeat;mask:url(/app-glyphs/chatgpt.png) center/contain no-repeat"></i></i>';
  else mark = '<i class="orb" style="left:0;top:0;box-shadow:inset 0 0 0 1px rgba(246,244,236,.11)"><svg viewBox="0 0 24 24" style="position:absolute;inset:6px" fill="none" stroke="rgba(246,244,236,.64)" stroke-width="2"><rect x="3" y="7" width="18" height="10" rx="2"/><path d="M7 13h.01"/></svg></i>';
  return `<span class="a" style="left:${x}px;top:${y}px;width:24px;height:24px">${mark}</span><span class="a t135" style="left:${x + 34}px;top:${y + 3}px">${esc(name)}</span>`;
}
function rowHTML(r, y, { open = 0, tint = 0, hover = false } = {}) {
  const [time, by, change, kind, name, folder] = r;
  let h = `<div class="row" style="top:${y}px;background:${open > 0 ? '#1F1F1C' : hover ? 'rgba(246,244,236,.035)' : tint ? `rgba(142,197,244,${(0.14 * tint).toFixed(3)})` : 'transparent'}"></div>`;
  const mid = y + ROW_H / 2;
  h += `<span class="a" style="left:${X.chev}px;top:${mid - 7.5}px">${CHEV(90 * open, open || hover ? '#F6F4EC' : 'rgba(246,244,236,.42)')}</span>`;
  h += `<span class="a t135 ink2" style="left:${X.time}px;top:${mid - 9}px">${time}</span>`;
  h += who(by, X.by, mid - 12);
  h += `<i class="a" style="left:${X.change}px;top:${mid - 3.5}px;width:7px;height:7px;border-radius:50%;background:${DOT[change]}"></i><span class="a t135" style="left:${X.change + 15}px;top:${mid - 9}px">${change}</span>`;
  h += `<img class="a" src="${icon(kind)}" style="left:${X.source}px;top:${mid - 13}px;width:26px;height:26px" alt="">`;
  h += `<span class="a" style="left:${X.source + 38}px;top:${mid - 19}px;font:500 14.5px/19px Figtree">${esc(name)}</span>`;
  h += `<i class="a" style="left:${X.source + 38}px;top:${mid + 6}px;width:6px;height:6px;border-radius:50%;background:#B9D6F2"></i><span class="a ink3" style="left:${X.source + 50}px;top:${mid + 1}px;font:12.5px/16px Figtree">${esc(folder)}</span>`;
  return h;
}

// The change opened: facts, the cell typed into, and the recalculated cells behind a fold.
function diffHTML(y, open, fold) {
  const x = COL.pad + COL.chev, w = PAGE.w - x - COL.pad;
  let h = `<div class="a" style="left:${x}px;top:${y + 4}px;width:${w}px;opacity:${open.toFixed(3)};transform:translateY(${(-6 * (1 - open)).toFixed(2)}px)">`;
  [['Sheet', 'P&L'], ['Cell', 'D12'], ['Version', '6 → 7'], ['Saved by', 'You, 14:02']].forEach(([k, v], i) => {
    h += `<span class="a ink3" style="left:${i * 118}px;top:0;font:12px/16px Figtree">${k}</span><span class="a t135" style="left:${i * 118}px;top:18px">${esc(v)}</span>`;
  });
  const boxH = 38 + 2 * 26 + 8 + 40 + (fold ? 2 * 26 * fold + 8 * fold : 0);
  h += `<div class="box" style="left:0;top:52px;width:${w}px;height:${boxH.toFixed(1)}px">`;
  h += `<span class="a ink2" style="left:16px;top:11px;font:500 12.5px/16px Figtree">Cells typed into</span><span class="a" style="left:${w - 76}px;top:11px;font:500 12.5px/16px Figtree;font-variant-numeric:tabular-nums"><span style="color:#D4F75C">+1</span>&nbsp;&nbsp;<span style="color:#E5B19C">−1</span></span>`;
  h += '<i class="rule" style="top:38px"></i>';
  const line = (yy, sign, c, words, val, tint) => `<i class="a" style="left:0;right:0;top:${yy}px;height:26px;background:${tint}"></i><span class="a t135" style="left:16px;top:${yy + 4}px;width:22px;color:${c}">${sign}</span><span class="a t135" style="left:40px;top:${yy + 4}px">${words}</span><span class="a t135" style="left:300px;top:${yy + 4}px">${val}</span>`;
  h += line(42, '−', '#E5B19C', 'D12 · Operating revenue · Q3 actual', '4.82', 'rgba(201,103,73,.12)');
  h += line(68, '+', '#D4F75C', 'D12 · Operating revenue · Q3 actual', '4.86', 'rgba(212,247,92,.08)');
  h += `<i class="rule" style="top:102px"></i><span class="a" style="left:16px;top:114px;width:10px;height:10px;transform:rotate(${90 * fold}deg)">${CHEV(0, 'rgba(246,244,236,.64)').replace('width="15" height="15"', 'width="11" height="11"')}</span>`;
  h += `<span class="a ink2" style="left:34px;top:111px;font:13px/17px Figtree">Recalculated · 2 cells</span>`;
  if (fold > 0) {
    const f = (yy, words, a, b) => `<span class="a t135" style="left:40px;top:${yy}px">${words}</span><span class="a t135 ink3" style="left:300px;top:${yy}px;text-decoration:line-through">${a}</span><span class="a t135" style="left:360px;top:${yy}px;color:#D4F75C">${b}</span>`;
    h += `<div class="a" style="left:0;top:140px;width:${w}px;opacity:${fold.toFixed(3)}">${f(0, 'D14 · Gross profit · Q3', '1.85', '1.89')}${f(26, 'D15 · Gross margin · Q3', '38.4%', '38.9%')}</div>`;
  }
  return `${h}</div></div>`;
}

function render(t) {
  t = ((t % LEN) + LEN) % LEN;
  const moves = ev.filter((e) => e.k === 'pointer' && e.t <= t);
  let pt = null;
  for (const e of moves) pt = { ...e, from: pt ? pointerAt(pt, e.t) : { x: e.x, y: e.y } };
  const p = pointerAt(pt, t);

  // The title row: traffic lights, the sidebar button, the page's name; the page set into the window below it.
  let h = '<i class="a" style="left:18px;top:19px;width:14px;height:14px;border-radius:50%;background:#ff5f57"></i><i class="a" style="left:41px;top:19px;width:14px;height:14px;border-radius:50%;background:#febc2e"></i><i class="a" style="left:64px;top:19px;width:14px;height:14px;border-radius:50%;background:#28c840"></i>';
  h += '<span class="a" style="left:98px;top:16px;width:20px;height:20px"><svg viewBox="0 0 24 24" fill="none" stroke="rgba(246,244,236,.64)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/></svg></span>';
  h += '<span class="a" style="left:132px;top:15px;font:600 15px/22px Figtree,-apple-system">Recent Changes</span>';
  h += `<span class="a" style="left:${W - 92}px;top:16px;width:20px;height:20px"><svg viewBox="0 0 24 24" fill="none" stroke="rgba(246,244,236,.64)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m4 17 6-6-6-6M12 19h8"/></svg></span>`;

  // The page: the header, then the rows; the new one slides in at the top once listed and opens on its click.
  let pg = `<span class="a ink3" style="left:${X.time}px;top:13px;font:12.5px/16px Figtree">Time</span><span class="a ink3" style="left:${X.by}px;top:13px;font:12.5px/16px Figtree">By</span>`
    + `<span class="a ink3" style="left:${X.change}px;top:13px;font:12.5px/16px Figtree">Change</span><span class="a ink3" style="left:${X.source}px;top:13px;font:12.5px/16px Figtree">Source</span>`;
  const slide = t >= listed ? spring((t - listed) / 1000, 380, 34) : 0;
  const open = t >= opened ? spring((t - opened) / 1000, 400, 36) : 0;
  const fold = t >= folded ? spring((t - folded) / 1000, 420, 36) : 0;
  const diffH = (4 + 52 + 38 + 2 * 26 + 8 + 40 + 2 * 26 * clamp(fold) + 8 * clamp(fold) + 24) * clamp(open);
  let y = HEAD_H + ROW_H * (slide - 1);
  const localP = { x: p.x - PAGE.x, y: p.y - PAGE.y };
  if (t >= listed) {
    const hover = localP.y > y && localP.y < y + ROW_H;
    pg += rowHTML(FRESH, y, { open: clamp(open), tint: 1 - seg(t, listed + 2200, listed + 3400), hover });
    if (open > 0.01) pg += diffHTML(y + ROW_H, clamp(open), clamp(fold));
    y += ROW_H + diffH;
  } else y = HEAD_H;
  ROWS.forEach((r) => { if (y < PAGE.h + 20) pg += rowHTML(r, y, { hover: localP.y > y && localP.y < y + ROW_H && t < listed }); y += ROW_H; });
  if (t >= listed && open > 0) {
    // The opened row and its detail share the raised colour.
    pg = pg.replace('<div class="row" style="top:', `<i class="a" style="left:0;right:0;top:${HEAD_H + ROW_H * (slide - 1)}px;height:${(ROW_H + diffH).toFixed(1)}px;background:#1F1F1C;opacity:${clamp(open).toFixed(3)}"></i><div class="row" style="top:`);
  }
  // The pill floats over the list until it is clicked.
  const pIn = t >= pillAt ? spring((t - pillAt) / 1000, 380, 26) : 0, pOut = seg(t, listed, listed + 180);
  const press = t > listed - 120 && t < listed + 60 ? 0.96 : 1;
  if (pIn > 0 && pOut < 1) {
    pg += `<div class="pillnew" style="left:${PAGE.w / 2 - 66}px;top:${HEAD_H + 12}px;opacity:${(clamp(pIn) * (1 - pOut)).toFixed(3)};transform:translateY(${(-24 * (1 - pIn)).toFixed(2)}px) scale(${press})">`
      + '<svg viewBox="0 0 12 12" width="11.5" height="11.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 10V2M2.5 5.5 6 2l3.5 3.5"/></svg>1 new change</div>';
  }
  h += `<div class="page">${pg}</div>`;
  lp.innerHTML = h;
  placePointer(pointer, p, 'arrow');
}

ready(render, { len: LEN, fps: FPS, frames: Math.round(LEN / (1000 / FPS)), size: SIZE, poster: folded + 900,
  moments: { pillAt, listed, opened, folded } });
