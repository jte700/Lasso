// Cloud drives: the top right of the screen, Outlook open under the menu bar. A click on Lasso's mascot opens its
// panel (StatusPopover: the header with Suggest While Typing, then the sections); Google Drive is switched on under
// Cloud Drives and Lasso reads it. Back in the email, "Retention held at" brings up the card with the figure from
// a memo in that drive, and Tab puts it in, linked.
import { $, esc, clamp, seg, spring, script, measurer, pointerAt, placePointer, caretOn, outlook, cardHTML, ghost,
  linkedWords, quoted, MASCOT, stage, ready } from '../kit.js';

const WIN = { x: 20, y: 40 };
const BODY_X = WIN.x + 41.5, LINE_TOP = WIN.y + 313, LINE_H = 20;
const width = measurer('16px Aptos');
const TYPED = 'Retention held at ';
const ICON = { x: 388, y: 13 };                              // Lasso's mascot in the menu bar
const PANEL = { x: ICON.x - 148, y: 30, w: 296 };

const LOGO = {
  google: '<svg viewBox="0 0 24 24"><path fill="#00ac47" d="M8.67 4 12 9.8 5.33 20.4 2 14.8z"/><path fill="#2684fc" d="M5.33 20.4h13.34L22 14.8H8.67z"/><path fill="#ffba00" d="M8.67 4h6.66L22 14.8h-6.67z"/></svg>',
  onedrive: '<svg viewBox="0 0 24 24"><circle fill="#0364b8" cx="13.6" cy="11" r="5.4"/><circle fill="#0364b8" cx="7.6" cy="14" r="3.6"/><rect fill="#1490df" x="7.6" y="12.4" width="11.6" height="5.6" rx="1.2"/><circle fill="#1490df" cx="18.6" cy="14.6" r="3.4"/><circle fill="#1490df" cx="13.6" cy="11.4" r="4.4"/></svg>',
  icloud: '<svg viewBox="0 0 24 24"><defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5ac8fa"/><stop offset="1" stop-color="#0a84ff"/></linearGradient></defs><path fill="url(#sky)" d="M6.5 18h11a4 4 0 0 0 .4-7.98A5.5 5.5 0 0 0 7.6 8.6 4.75 4.75 0 0 0 6.5 18z"/></svg>',
  dropbox: '<svg viewBox="0 0 24 24"><path fill="#0061fe" d="m7.4 3.8 4.2 2.6-4.2 2.6-4.2-2.6zm9.2 0 4.2 2.6-4.2 2.6-4.2-2.6zM7.4 9.4l4.2 2.6-4.2 2.6-4.2-2.6zm9.2 0 4.2 2.6-4.2 2.6-4.2-2.6zM12 15.2l4.2 2.6-4.2 2.6-4.2-2.6z"/></svg>',
};
const CHEV = '<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m3.5 2 3 3-3 3"/></svg>';

// The memo in Google Drive the suggestion comes from, as the card's preview shows its page.
const memo = {
  sheet: { file: 'Budget memo.docx', icon: 'docx', tab: 'Google Drive' }, label: 'Retention held · Budget memo', value: '5%', col: '', cell: '',
  preview: '<div class="abs" style="left:384px;top:83.5px;width:358px;height:250px;border-radius:10px;overflow:hidden;background:#fff;box-shadow:inset 0 0 0 .75px var(--table-edge);white-space:normal">'
    + '<div style="padding:16px 18px;font:11px/16px Aptos,-apple-system;color:#222"><div style="font:600 14px/20px Aptos;margin-bottom:8px">Budget memo, 2026</div>'
    + '<p style="margin:0 0 8px">Headcount grows by six roles, all in the second half.</p>'
    + '<p style="margin:0 0 8px"><span style="background:rgba(52,199,89,.22);border-radius:2px">Retention held at <b>5%</b></span> across the year, so the plan keeps the current bonus pool.</p>'
    + '<p style="margin:0">Travel is cut by a fifth against 2025.</p></div></div>',
};
const others = [
  { sheet: { file: 'people_metrics.xlsx', icon: 'xlsx', tab: 'Retention', cols: [] }, label: 'Retention rate · 2025', value: '4.6%', col: '', cell: 'C9' },
  { sheet: { file: 'Board pack Q3.pdf', icon: 'pdf', tab: 'page 6' }, label: 'Retention held steady', value: '', col: '', cell: '' },
];

// ---------- the script ----------
const sc = script(21), ev = sc.ev;
sc.push('pointer', { x: 300, y: 470, dur: 0 });
sc.wait(500);
sc.press('pointer', 0, { x: ICON.x, y: ICON.y + 1, dur: 760 });
sc.wait(760 + 260);
sc.press('click', 0);
const opened = sc.T;
sc.wait(900);
const SW = { x: PANEL.x + PANEL.w - 14 - 16, y: PANEL.y + 92 + 16 };
sc.press('pointer', 0, { x: SW.x, y: SW.y, dur: 620 });
sc.wait(620 + 320);
sc.press('click', 0);
const switched = sc.T;
sc.wait(2300);
sc.press('pointer', 0, { x: BODY_X + 40, y: LINE_TOP + 2 * LINE_H + 10, dur: 820 });
sc.wait(820 + 260);
sc.press('click', 0);
const closed = sc.T;
sc.wait(420);
sc.type(TYPED);
sc.press('card', 200);
const carded = sc.T;
sc.press('tab', 1300);
const tabbed = sc.T;
sc.wait(200);
sc.type('.');
sc.wait(2200);
const FPS = 60, LEN = Math.round(sc.T / (1000 / FPS)) * (1000 / FPS);

// ---------- the scene ----------
const MENUBAR = `<div id="menubar" style="position:absolute;left:-1400px;top:0;width:1974px;height:26px"></div>`
  + `<div class="sys" style="left:${ICON.x - 11}px;top:2px;width:22px;height:22px;border-radius:5px" id="iconbg"></div>`
  + `<span class="sys" style="left:${ICON.x - 8}px;top:5px;width:16px;height:16px;color:var(--bar-ink)">${MASCOT}</span>`
  + `<span class="sys" style="left:414px;top:6px;width:20px;height:14px;color:var(--bar-ink)"><svg viewBox="0 0 20 14" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1" y="2" width="15" height="10" rx="2.6"/><rect x="3" y="4" width="10" height="6" rx="1.2" fill="currentColor" stroke="none"/><path d="M18 5.5v3" stroke-linecap="round"/></svg></span>`
  + `<span class="sys" style="left:446px;top:5px;width:17px;height:15px;color:var(--bar-ink)"><svg viewBox="0 0 17 13" fill="currentColor"><path d="M8.5 2.2c2.5 0 4.8 1 6.5 2.6l1.2-1.3A11 11 0 0 0 8.5.4 11 11 0 0 0 .8 3.5L2 4.8a9.3 9.3 0 0 1 6.5-2.6Zm0 3.6c1.5 0 2.9.6 3.9 1.6l1.3-1.3A7.4 7.4 0 0 0 8.5 4a7.4 7.4 0 0 0-5.2 2.1l1.3 1.3a5.6 5.6 0 0 1 3.9-1.6Zm0 3.6c.6 0 1.2.3 1.6.7L8.5 11.8 6.9 10.1c.4-.4 1-.7 1.6-.7Z"/></svg></span>`
  + `<span class="sys" style="left:478px;top:5px;font:500 13px/16px -apple-system,system-ui;color:var(--bar-ink)">Fri 5 Dec  14:02</span>`;
$('scene').innerHTML = `<div style="position:absolute;left:${WIN.x}px;top:${WIN.y}px">`
  + outlook({ w: 720, h: 700, subject: 'Re: 2026 plan', to: ['Leadership team'],
    body: '<div class="ln">Hi all,</div><div class="ln"></div><div class="ln" id="line"></div><div class="ln"></div><div class="ln">Best,</div><div class="ln">Alex</div>'
      + quoted({ from: 'Sam Ortiz', email: 'sam@riverbend.co', sent: 'Thursday, 4 December 2026 at 09:05', to: 'Leadership team', subject: '2026 plan',
        lines: ['Hi all,', '', 'Where did we land on retention for next year?', '', 'Sam'] }) })
  + '</div>' + MENUBAR
  + '<div class="card" id="card"></div><div class="lg" id="panel" style="opacity:0;border-radius:18px"></div><img class="pointer" id="pointer" alt="">';
const line = $('line'), card = $('card'), panel = $('panel'), pointer = $('pointer'), iconbg = $('iconbg'), menubar = $('menubar');
const style = document.createElement('style');
style.textContent = `
:root { --bar: rgba(238, 240, 244, .72); --bar-ink: rgba(0, 0, 0, .85); --hi: rgba(0, 0, 0, .1); }
:root[data-theme="dark"] { --bar: rgba(28, 30, 34, .62); --bar-ink: rgba(255, 255, 255, .9); --hi: rgba(255, 255, 255, .18); }
#menubar { background: var(--bar); -webkit-backdrop-filter: blur(30px) saturate(180%); backdrop-filter: blur(30px) saturate(180%); }
.prow { position: absolute; left: 6px; right: 6px; height: 32px; border-radius: 8px; }
.prow .lg-logo { position: absolute; left: 10px; top: 7px; width: 18px; height: 18px; }
.prow b { position: absolute; left: 38px; top: 1.5px; font: 500 13px/17px -apple-system, system-ui; color: var(--label); white-space: nowrap; }
.prow small { position: absolute; left: 38px; top: 17px; font: 10.5px/13px -apple-system, system-ui; color: var(--second); white-space: nowrap; }
.phead { position: absolute; left: 16px; font: 600 12px/16px -apple-system, system-ui; color: var(--second); white-space: nowrap; }
.pitem { position: absolute; left: 16px; font: 13px/17px -apple-system, system-ui; color: var(--label); white-space: nowrap; }
.prule { position: absolute; left: 14px; right: 14px; height: .5px; background: var(--sep); }
`;
document.head.append(style);
stage({ size: [600, 600], frame: { x: -26, y: 0, w: 600, h: 600 }, focus: { x: 300, y: 290, rx: 460, ry: 380 } });

function panelHTML(t) {
  const on = t >= switched ? clamp(spring((t - switched) / 1000, 500, 30), 0, 1.08) : 0;
  const reading = t >= switched && t < switched + 1700;
  let h = `<div class="abs" style="left:14px;top:12px;font:600 13px/18px -apple-system,system-ui;color:var(--label)">Lasso</div>`;
  h += `<div class="abs" style="left:14px;top:30px;font:11px/14px -apple-system,system-ui;color:var(--second)">${reading ? 'Reading Google Drive…' : `Suggesting from 3 folders and ${t >= switched ? 3 : 2} drives`}</div>`;
  h += `<i class="switch on" style="left:${PANEL.w - 14 - 38}px;top:14px;width:38px;height:22px;border-radius:11px"><i style="left:18px;width:19px;height:19px;top:1.5px"></i></i>`;
  h += '<i class="prule" style="top:56px"></i>';
  h += `<div class="phead" style="top:66px">Cloud Drives</div><span class="sym" style="left:${PANEL.w - 26}px;top:69px;width:10px;height:10px;transform:rotate(90deg)">${CHEV}</span>`;
  const rows = [
    ['google', 'Google Drive', reading ? `Reading ${Math.round(1214 * seg(t, switched + 200, switched + 1600)).toLocaleString('en-US')} files…` : t >= switched ? 'My Drive and shared drives' : 'Not on', on],
    ['onedrive', 'OneDrive', 'Riverbend', 1], ['icloud', 'iCloud Drive', 'Desktop and Documents', 1],
  ];
  rows.forEach(([logo, name, sub, k], i) => {
    const y = 88 + 34 * i;
    h += `<div class="prow" style="top:${y}px"><span class="lg-logo">${LOGO[logo]}</span><b>${name}</b><small>${esc(sub)}</small>`
      + `<i class="switch${k > 0.5 ? ' on' : ''}" style="left:${PANEL.w - 12 - 14 - 32}px;top:6.5px;${i === 0 && k > 0 && k < 1 ? `background:rgba(10,132,255,${k.toFixed(2)})` : ''}"><i style="transform:translateX(${(13 * k).toFixed(2)}px)"></i></i></div>`;
  });
  h += `<div class="prow" style="top:190px"><span class="lg-logo">${LOGO.dropbox}</span><b style="top:7.5px">Connect Dropbox…</b></div>`;
  h += '<i class="prule" style="top:232px"></i>';
  h += `<div class="phead" style="top:242px">Work Directories</div><span class="sym" style="left:${PANEL.w - 26}px;top:245px;width:10px;height:10px">${CHEV}</span>`;
  h += `<div class="phead" style="top:270px">Connected Apps</div><span class="sym" style="left:${PANEL.w - 26}px;top:273px;width:10px;height:10px">${CHEV}</span>`;
  h += '<i class="prule" style="top:298px"></i>';
  h += '<div class="pitem" style="top:308px">Check a Document…</div><div class="pitem" style="top:334px">Settings…</div><div class="pitem" style="top:360px">Quit Lasso</div>';
  return h;
}

let cardKey = '';
function render(t) {
  t = ((t % LEN) + LEN) % LEN;
  const moves = ev.filter((e) => e.k === 'pointer' && e.t <= t);
  let pt = null;
  for (const e of moves) pt = { ...e, from: pt ? pointerAt(pt, e.t) : { x: e.x, y: e.y } };
  const p = pointerAt(pt, t);

  // The panel: opens on the click, the menu bar item lit while it is open, and closes on the click in the email.
  const open = t >= opened && t < closed + 150;
  iconbg.style.background = t >= opened && t < closed ? 'var(--hi)' : 'transparent';
  if (open) {
    const s = spring((t - opened) / 1000, 600, 40);
    panel.innerHTML = panelHTML(t);
    Object.assign(panel.style, { left: `${PANEL.x}px`, top: `${PANEL.y}px`, width: `${PANEL.w}px`, height: '388px',
      opacity: (clamp(s * 1.5) * (1 - seg(t, closed, closed + 150))).toFixed(3), transform: `scale(${(0.96 + 0.04 * s).toFixed(4)})`, transformOrigin: '50% 0' });
  } else panel.style.opacity = 0;

  // The email line: typed, the ghost while the card is up, then 5% linked and the full stop.
  const chars = ev.filter((e) => e.k === 'ch' && e.t <= t);
  const lastKey = chars[chars.length - 1];
  const typed = chars.map((e) => e.ch).join('');
  const before = typed.slice(0, TYPED.length), after = typed.slice(TYPED.length);
  let h = esc(before);
  if (t >= tabbed) h += linkedWords('5%', tabbed, t) + esc(after);
  const caretShown = t >= closed && caretOn(t, Math.max(lastKey ? lastKey.t : -1e9, t >= tabbed ? tabbed : -1e9), closed);
  h += `<span class="caret" style="opacity:${caretShown ? 1 : 0}"></span>`;
  if (t >= carded && t < tabbed + 700) h += t < tabbed ? ghost('5%', carded, t) : '';
  line.innerHTML = h;

  const caretX = BODY_X + width(TYPED);
  if (t >= carded && t < tabbed + 130) {
    if (!cardKey) { card.innerHTML = cardHTML({ rows: [memo, ...others], sel: 0 }); cardKey = 'y'; }
    card.style.left = `${caretX - 171}px`; card.style.top = `${LINE_TOP + 2 * LINE_H + LINE_H + 1.5}px`;
    card.style.opacity = (seg(t, carded, carded + 90) * (1 - seg(t, tabbed, tabbed + 120))).toFixed(3);
  } else card.style.opacity = 0;

  // The pointer, hidden once typing starts.
  const typing = lastKey && lastKey.t > (moves[moves.length - 1]?.t ?? 0);
  placePointer(pointer, typing ? null : p, t < closed - 400 ? 'arrow' : 'ibeam');
}

ready(render, { len: LEN, fps: FPS, frames: Math.round(LEN / (1000 / FPS)), size: [600, 600], poster: switched + 2000,
  moments: { opened, switched, closed, carded, tabbed } });
