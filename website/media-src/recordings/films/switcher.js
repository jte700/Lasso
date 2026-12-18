// ⌥Tab: choosing where suggestions come from without going to the menu bar (ScopeSwitcher.swift). In a reply in
// Outlook, ⌥Tab puts the glass pill under the caret on All; Tab rolls it through the folders and Return keeps
// Halden, so the card that follows offers only Halden's files and names the folder in its footer. Holding ⌥Tab
// grows the pill into the list of every folder (ScopeSwitcherList.swift), where ↓ and Return pick another. Then
// ⌥Tab and ↓ roll the pill to its second row, the AI writer a backslash prompt goes to: Tab through ChatGPT,
// Claude and Copilot, Return keeps Claude. The keys pressed show at the foot, as a screen recorder shows them.
import { $, esc, clamp, seg, mix, spring, script, measurer, caretOn, outlook, cardHTML, linkedWords, ghost, tabKey,
  quoted, MASCOT, stage, ready } from '../kit.js';

const W = 940, BODY_X = 41.5, LINE_TOP = 313, LINE_H = 20;
const width = measurer('16px Aptos');
const text13 = measurer('13px -apple-system, system-ui');
const semi13 = measurer('600 13px -apple-system, system-ui');

// SF Symbols' folder.fill, in the folder's colour from the Lasso menu (DirectoryColors.swift's presets).
const FOLDER = '<svg viewBox="0 0 20 16" fill="currentColor"><path d="M1.6 3.3c0-1.2.9-2.1 2.1-2.1h3.7c.6 0 1.1.2 1.5.6l1.2 1.3h6.2c1.2 0 2.1.9 2.1 2.1v7.9c0 1.2-.9 2.1-2.1 2.1H3.7c-1.2 0-2.1-.9-2.1-2.1V3.3Z"/></svg>';
const COPILOT = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M23.922 16.992c-.861 1.495-5.859 5.023-11.922 5.023-6.063 0-11.061-3.528-11.922-5.023A.641.641 0 0 1 0 16.736v-2.869a.841.841 0 0 1 .053-.22c.372-.935 1.347-2.292 2.605-2.656.167-.429.414-1.055.644-1.517a10.195 10.195 0 0 1-.052-1.086c0-1.331.282-2.499 1.132-3.368.397-.406.89-.717 1.474-.952 1.399-1.136 3.392-2.093 6.122-2.093 2.731 0 4.767.957 6.166 2.093.584.235 1.077.546 1.474.952.85.869 1.132 2.037 1.132 3.368 0 .368-.014.733-.052 1.086.23.462.477 1.088.644 1.517 1.258.364 2.233 1.721 2.605 2.656a.832.832 0 0 1 .053.22v2.869a.641.641 0 0 1-.078.256ZM12.172 11h-.344a4.323 4.323 0 0 1-.355.508C10.703 12.455 9.555 13 7.965 13c-1.725 0-2.989-.359-3.782-1.259a2.005 2.005 0 0 1-.085-.104L4 11.741v6.585c1.435.779 4.514 2.179 8 2.179 3.486 0 6.565-1.4 8-2.179v-6.585l-.098-.104s-.033.045-.085.104c-.793.9-2.057 1.259-3.782 1.259-1.59 0-2.738-.545-3.508-1.492a4.323 4.323 0 0 1-.355-.508h-.016.016Zm.641-2.935c.136 1.057.403 1.913.878 2.497.442.544 1.134.938 2.344.938 1.573 0 2.292-.337 2.657-.751.384-.435.558-1.15.558-2.361 0-1.14-.243-1.847-.705-2.319-.477-.488-1.319-.862-2.824-1.025-1.487-.161-2.192.138-2.533.529-.269.307-.437.808-.438 1.578v.021c0 .265.021.562.063.893Zm-1.626 0c.042-.331.063-.628.063-.894v-.02c-.001-.77-.169-1.271-.438-1.578-.341-.391-1.046-.69-2.533-.529-1.505.163-2.347.537-2.824 1.025-.462.472-.705 1.179-.705 2.319 0 1.211.175 1.926.558 2.361.365.414 1.084.751 2.657.751 1.21 0 1.902-.394 2.344-.938.475-.584.742-1.44.878-2.497Z"/><path d="M14.5 14.25a1 1 0 0 1 1 1v2a1 1 0 0 1-2 0v-2a1 1 0 0 1 1-1Zm-5 0a1 1 0 0 1 1 1v2a1 1 0 0 1-2 0v-2a1 1 0 0 1 1-1Z"/></svg>';
const CHECK = '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2.6 7.5l2.9 2.9 6-6.7"/></svg>';
const RETURN = '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5v4.2a2 2 0 0 1-2 2H2.8"/><path d="M5.6 5.6 2.6 8.7l3 3"/></svg>';

const FOLDERS = [
  { title: 'All', mark: 'mascot' },
  { title: 'Riverbend', color: '23, 125, 255' },
  { title: 'Okafor & Sons', color: '51, 194, 99' },
  { title: 'Halden', color: '255, 150, 46' },
  { title: 'Marlow Trust', color: '168, 99, 240' },
  { title: 'Archive 2024', color: '36, 184, 184' },
  { title: 'Templates', color: '240, 87, 156' },
];
// The writers this Mac has, None first, as WriterChoice offers them; logos drawn as LassoSymbol draws "ai:<id>".
const WRITERS = [{ title: 'None', mark: 'none' }, { title: 'ChatGPT', mark: 'chatgpt' }, { title: 'Claude', mark: 'claude' }, { title: 'Copilot', mark: 'copilot' }];

const accounts = {
  file: 'halden_mgmt_accounts.xlsx', icon: 'xlsx', tab: 'P&L',
  cols: [['A', 'GBP M'], ['B', 'Q1'], ['C', 'Q2'], ['D', 'Q3\nactual'], ['E', 'Q3\nbudget']],
  rows: [[8, 'Revenue', '2.12', '2.28', '2.41', '2.55'], [9, 'Cost of sales', '1.31', '1.40', '1.47', '1.52'],
    [10, 'Gross profit', '0.81', '0.88', '0.94', '1.03'], [11, 'Gross margin', '38.2%', '38.6%', '39.0%', '40.4%'],
    [12, 'Overheads', '0.52', '0.55', '0.57', '0.56']],
};
const S = (label, value, col) => ({ sheet: accounts, label, value, col, cell: `${col}8`, ghost: value });
const offered = [S('Revenue · Q3 actual', '2.41', 'D'), S('Revenue · Q3 budget', '2.55', 'E'), S('Revenue · Q2', '2.28', 'C')];

// ---------- the script ----------
const sc = script(23), ev = sc.ev;
const K = (k, keys, gap, extra = {}) => sc.press(k, gap, { keys, ...extra });
sc.wait(700);
K('open', ['⌥', '⇥'], 0);
const opened = sc.T;
K('roll', ['⇥'], 760, { dir: 1 }); K('roll', ['⇥'], 640, { dir: 1 }); K('roll', ['⇥'], 640, { dir: 1 });
K('choose', ['↩'], 820);
const chosen = sc.T;
sc.wait(420);
sc.type('Halden’s Q3 revenue was ');
sc.press('card', 170, { rows: offered });
const cardAt = sc.T;
K('tab', ['⇥'], 1500);
sc.wait(200);
sc.type(' million.');
sc.wait(900);
K('open', ['⌥', '⇥'], 0, { hold: 1000 });
const held = sc.T;
sc.press('list', 430);                 // the key repeats: ⌥Tab is held, and the pill grows into the list
K('ldown', ['↓'], 1350);
K('lchoose', ['↩'], 900);
const picked = sc.T;
sc.wait(900);
K('open', ['⌥', '⇥'], 0);
const writersOpen = sc.T;
K('row', ['↓'], 900);
const writersRow = sc.T;
K('roll', ['⇥'], 900, { dir: 1 }); K('roll', ['⇥'], 700, { dir: 1 }); K('roll', ['⇧', '⇥'], 760, { dir: -1 });
K('choose', ['↩'], 820);
const done = sc.T;
sc.wait(1100);
K('select', ['⇧', '⌘', '←'], 0);
K('del', ['⌫'], 420);
sc.wait(800);
const FPS = 60, LEN = Math.round(sc.T / (1000 / FPS)) * (1000 / FPS);

// ---------- what is true at time t ----------
function stateAt(t) {
  const st = { segs: [{ text: '' }], typedAt: -1e9, card: null, cards: [], ghost: null, select: false,
    folder: 0, writer: 1, sw: null, keys: null };
  const plain = () => { const last = st.segs[st.segs.length - 1]; if (last.link) st.segs.push({ text: '' }); return st.segs[st.segs.length - 1]; };
  const lineText = () => st.segs.map((s) => s.text).join('');
  for (const e of ev) {
    if (e.t > t) break;
    if (e.keys) st.keys = e;
    const sw = st.sw;
    if (e.k === 'ch') { plain().text += e.ch; st.typedAt = e.t; }
    else if (e.k === 'card') {
      st.card = { rows: e.rows, sel: 0, at: e.t, x: BODY_X + width(lineText()), closeAt: null, scope: FOLDERS[st.folder].title };
      st.cards.push(st.card);
      st.ghost = { text: e.rows[0].ghost, at: e.t };
    } else if (e.k === 'tab') {
      st.segs.push({ text: st.card.rows[0].ghost, link: { at: e.t } });
      st.card.closeAt = e.t; st.card = null;
      st.ghost = { ...st.ghost, acceptedAt: e.t };
      st.typedAt = e.t;
    } else if (e.k === 'open') {
      // The pill opens on the folder in use, the writer in use waiting on the row below.
      st.sw = { at: e.t, closeAt: null, row: 'folders', shown: st.folder, writer: st.writer, current: true, currentAt: -1e9,
        roll: null, list: null, caretX: BODY_X + width(lineText()) };
    } else if (e.k === 'roll' && sw) {
      const was = { row: sw.row, entry: sw.row === 'folders' ? sw.shown : sw.writer };
      if (sw.row === 'folders') sw.shown = (sw.shown + e.dir + FOLDERS.length) % FOLDERS.length;
      else sw.writer = (sw.writer + e.dir + WRITERS.length) % WRITERS.length;
      sw.roll = { at: e.t, forward: e.dir > 0, from: was };
      const current = sw.row === 'folders' ? sw.shown === st.folder : sw.writer === st.writer;
      if (current !== sw.current) { sw.current = current; sw.currentAt = e.t; }
    } else if (e.k === 'row' && sw) {
      sw.roll = { at: e.t, forward: true, from: { row: sw.row, entry: sw.shown } };
      sw.row = 'writers';
      const current = sw.writer === st.writer;
      if (current !== sw.current) { sw.current = current; sw.currentAt = e.t; }
    } else if (e.k === 'list' && sw) {
      sw.list = { at: e.t, hl: sw.shown, from: sw.shown, hlAt: -1e9 };
    } else if (e.k === 'ldown' && sw?.list) {
      sw.list.from = sw.list.hl; sw.list.hl = (sw.list.hl + 1) % FOLDERS.length; sw.list.hlAt = e.t;
      sw.shown = sw.list.hl;
    } else if ((e.k === 'choose' || e.k === 'lchoose') && sw) {
      st.folder = sw.shown; st.writer = sw.writer;
      sw.closeAt = e.t;
    } else if (e.k === 'select') st.select = true;
    else if (e.k === 'del') { st.segs = [{ text: '' }]; st.select = false; st.typedAt = e.t; }
    if (st.sw && st.sw.closeAt != null && t > st.sw.closeAt + 120) st.sw = null;
  }
  if (st.ghost?.acceptedAt != null && t - st.ghost.acceptedAt > 700) st.ghost = null;
  st.text = lineText();
  return st;
}

// ---------- the pill and the list ----------
const dark = () => document.documentElement.dataset.theme === 'dark';
function markHTML(entry, size = 13) {
  if (entry.mark === 'mascot') return `<span class="mk" style="width:${size}px;height:${size}px;color:var(--label)">${MASCOT}</span>`;
  if (entry.mark === 'chatgpt' || entry.mark === 'claude') {
    const side = entry.mark === 'claude' ? size * 1.15 : size;
    const fill = entry.mark === 'claude' ? '#d97757' : (dark() ? '#fff' : '#000');
    return `<span class="mk" style="width:${side}px;height:${side}px;background:${fill};-webkit-mask:url(/app-glyphs/${entry.mark}.png) center/contain no-repeat;mask:url(/app-glyphs/${entry.mark}.png) center/contain no-repeat"></span>`;
  }
  if (entry.mark === 'copilot') return `<span class="mk" style="width:${size}px;height:${size}px;color:${dark() ? '#fff' : '#000'}">${COPILOT}</span>`;
  if (entry.mark === 'none') return `<span class="mk" style="width:${size}px;height:${size}px;color:var(--second)"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 13 11.5 4.5l1.5 1.5L4.5 14.5H3Z M2 2l12 12"/></svg></span>`;
  return `<span class="mk" style="width:${size + 3}px;height:${size}px;color:rgb(${entry.color})">${FOLDER}</span>`;
}
const entryOf = (row, i) => (row === 'folders' ? FOLDERS[i] : WRITERS[i]);
const LABEL = { folders: 'Suggest from', writers: 'Write with' };
const labelW = (entry) => 16 + 6 + Math.min(Math.ceil(semi13(entry.title)) + 1, 220);
const rowW = (row) => Math.ceil(text13(LABEL[row])) + 1;
// An entry's symbol and name, as ScopeEntryLabel draws them.
const entryHTML = (entry) => `<span class="ent"><span class="sy">${markHTML(entry)}</span><b>${esc(entry.title)}</b></span>`;

// The roll: the old name leaves upward, blurred, as the new one rises in from below (or the other way going back).
function rolled(now, before, p, forward, html) {
  const d = 32 * 0.7 * (forward ? 1 : -1), q = clamp(p);
  let h = `<span class="rl" style="transform:translateY(${(d * (1 - p)).toFixed(2)}px);filter:blur(${(3 * (1 - q)).toFixed(2)}px);opacity:${q.toFixed(3)}">${html(now)}</span>`;
  if (before != null && q < 1) h += `<span class="rl" style="transform:translateY(${(-d * p).toFixed(2)}px);filter:blur(${(3 * q).toFixed(2)}px);opacity:${(1 - q).toFixed(3)}">${html(before)}</span>`;
  return h;
}

function pillHTML(sw, t) {
  const r = sw.roll, p = r ? spring((t - r.at) / 1000, 341, 29.6) : 1;
  const entry = entryOf(sw.row, sw.row === 'folders' ? sw.shown : sw.writer);
  const before = r ? entryOf(r.from.row, r.from.entry) : null;
  const rowChanged = r && r.from.row !== sw.row;
  const lw = mix(rowChanged ? rowW(r.from.row) : rowW(sw.row), rowW(sw.row), p);
  const cw = mix(before ? labelW(before) : labelW(entry), labelW(entry), p);
  const c = clamp(seg(t, sw.currentAt, sw.currentAt + 150));
  const isCur = sw.current ? c : 1 - c;
  // The row's label rolls only when ↓ changes the row; a folder rolling past leaves it still.
  let h = `<span class="rowl" style="width:${lw.toFixed(2)}px">${rolled(LABEL[sw.row], rowChanged ? LABEL[r.from.row] : null, rowChanged ? p : 1, r?.forward ?? true, (s) => esc(s))}</span>`;
  h += `<span class="chip" style="width:${(cw + 24).toFixed(2)}px">${rolled(entry, before && (before !== entry) ? before : null, p, r?.forward ?? true, entryHTML)}</span>`;
  h += `<span class="cur"><i style="opacity:${isCur.toFixed(3)};color:var(--second)">${CHECK}</i><i style="opacity:${(1 - isCur).toFixed(3)};color:var(--third)">${RETURN}</i></span>`;
  const down = sw.row === 'writers' ? (rowChanged ? clamp(p) : 1) : 0;
  h += `<span class="dots"><i style="opacity:${mix(0.55, 0.18, down).toFixed(3)}"></i><i style="opacity:${mix(0.18, 0.55, down).toFixed(3)}"></i></span>`;
  return { html: h, width: 16 + lw + 8 + cw + 24 + 8 + 14 + 8 + 6 + 12 };
}

function listHTML(sw, folder, t) {
  const l = sw.list, p = spring((t - l.hlAt) / 1000, 815, 49.4);
  let h = '<div class="lhead">Suggest from</div>';
  FOLDERS.forEach((entry, i) => {
    const on = i === l.hl ? clamp(p) : i === l.from ? 1 - clamp(p) : 0;
    h += `<div class="lrow" style="top:${36 + 30 * i}px"><i class="lhl" style="opacity:${on.toFixed(3)}"></i>${entryHTML(entry)}`
      + `<span class="lchk" style="opacity:${i === folder ? 1 : 0}">${CHECK}</span></div>`;
  });
  return h;
}

// ---------- the keys pressed, drawn at the foot as a screen recorder draws them ----------
function keysHTML(e, t) {
  if (!e) return { html: '', o: 0 };
  const up = e.t + (e.hold || 0);
  const o = clamp(spring((t - e.t) / 1000, 520, 34)) * (1 - seg(t, up + 900, up + 1150));
  const pressed = e.hold ? seg(t, e.t, e.t + 60) * (1 - seg(t, up, up + 80)) : seg(t, e.t, e.t + 40) * (1 - seg(t, e.t + 120, e.t + 200));
  let h = e.keys.map((k) => `<span class="kk${k.length > 1 ? ' wide' : ''}" style="transform:translateY(${(2 * pressed).toFixed(2)}px);background:rgba(255,255,255,${(0.16 - 0.06 * pressed).toFixed(3)})">${k === '⌫' ? '⌫' : esc(k)}</span>`).join('');
  if (e.hold) h += `<span class="kh" style="opacity:${seg(t, e.t + 250, e.t + 450).toFixed(3)}">held</span>`;
  return { html: h, o };
}

// ---------- the scene ----------
const style = document.createElement('style');
style.textContent = `
.swp { position: absolute; height: 44px; border-radius: 22px; display: flex; align-items: center; padding: 0 12px 0 16px; gap: 8px; box-sizing: border-box;
  white-space: nowrap; transform-origin: 0 0; }
.swp .rowl { position: relative; height: 32px; overflow: hidden; font: 13px/32px -apple-system, system-ui; color: var(--second); flex: none; }
.swp .chip { position: relative; height: 32px; border-radius: 16px; overflow: hidden; flex: none; background: rgba(0, 0, 0, .08); }
:root[data-theme="dark"] .swp .chip { background: rgba(255, 255, 255, .1); }
.swp .rl { position: absolute; left: 0; top: 0; height: 32px; display: flex; align-items: center; }
.swp .chip .rl { left: 12px; }
.ent { display: inline-flex; align-items: center; gap: 6px; height: 32px; }
.ent .sy { width: 16px; height: 16px; display: grid; place-items: center; }
.ent b { font: 600 13px/16px -apple-system, system-ui; color: var(--label); }
.mk { display: block; flex: none; }
.mk svg { display: block; width: 100%; height: 100%; }
.swp .cur { position: relative; width: 14px; height: 14px; flex: none; }
.swp .cur i { position: absolute; inset: 1.5px; }
.swp .cur svg, .lchk svg { display: block; width: 100%; height: 100%; }
.swp .dots { display: flex; flex-direction: column; gap: 4px; width: 6px; align-items: center; flex: none; }
.swp .dots i { width: 4px; height: 4px; border-radius: 50%; background: var(--label); }
.swl { position: absolute; width: 310px; border-radius: 16px; transform-origin: 0 0; }
.swl .lhead { position: absolute; left: 18px; top: 18px; font: 500 12px/16px -apple-system, system-ui; color: var(--second); }
.swl .lrow { position: absolute; left: 6px; right: 6px; height: 30px; display: flex; align-items: center; padding: 0 10px; box-sizing: border-box; }
.swl .lrow .ent { height: 30px; }
.swl .lhl { position: absolute; inset: 0; border-radius: 9px; background: rgba(0, 0, 0, .1); }
:root[data-theme="dark"] .swl .lhl { background: rgba(255, 255, 255, .12); }
.swl .lrow .ent { position: relative; }
.lchk { position: absolute; right: 10px; top: 9px; width: 12px; height: 12px; color: var(--second); }
:root { --third: rgba(0, 0, 0, .28); }
:root[data-theme="dark"] { --third: rgba(255, 255, 255, .3); }
.keys { position: absolute; left: 50%; bottom: 24px; display: flex; align-items: center; gap: 7px; padding: 9px 11px; border-radius: 15px;
  background: rgba(24, 24, 26, .8); -webkit-backdrop-filter: blur(20px) saturate(160%); backdrop-filter: blur(20px) saturate(160%);
  box-shadow: 0 14px 40px rgba(0, 0, 0, .28), inset 0 0 0 .5px rgba(255, 255, 255, .14); transform-origin: 50% 100%; }
.keys .kk { min-width: 38px; height: 38px; padding: 0 8px; box-sizing: border-box; border-radius: 9px; display: grid; place-items: center;
  font: 500 19px/1 -apple-system, system-ui; color: #fff; box-shadow: inset 0 1px 0 rgba(255, 255, 255, .14), inset 0 -2px 0 rgba(0, 0, 0, .25); }
.keys .kh { font: 500 14px/1 -apple-system, system-ui; color: rgba(255, 255, 255, .62); padding: 0 4px 0 2px; }
`;
document.head.append(style);
$('scene').innerHTML = outlook({ w: W, h: 760, subject: 'Re: Q3 accounts', to: ['Dana Whitfield'],
  body: '<div class="sel-band" id="selband"></div><div class="ln" id="line"></div><div class="ln"></div><div class="ln">Best,</div><div class="ln">Alex</div>'
    + quoted({ from: 'Dana Whitfield', email: 'dana@haldenholdings.co.uk', sent: 'Thursday, 4 December 2026 at 09:40', to: 'Alex Rivera', subject: 'Q3 accounts',
      lines: ['Hi Alex,', '', 'Before Friday’s board meeting, could you confirm our Q3 revenue?', '', 'Thanks,', 'Dana'] }) })
  + '<div class="card" id="card"></div><div class="lg swp" id="pill" style="opacity:0"></div><div class="lg swl" id="list" style="opacity:0"></div>';
const card = $('card'), pill = $('pill'), list = $('list'), selband = $('selband'), line = $('line');
const keys = document.createElement('div');
keys.className = 'keys'; keys.style.opacity = 0;
$('stage').append(keys);
// A square card on the homepage, like the other features' films, framed on the reply's line and the switcher under it.
const SIZE = [600, 600];
stage({ size: SIZE, frame: { x: -26, y: 150, w: 640, h: 640 }, focus: { x: 280, y: 450, rx: 380, ry: 330 } });
keys.style.zoom = SIZE[0] / 800;

let cardKey = '';
function render(t) {
  t = ((t % LEN) + LEN) % LEN;
  const st = stateAt(t);

  // The line being written, its link, the caret and the ghost of what Tab would put in.
  let h = '';
  st.segs.forEach((s) => { h += s.link ? linkedWords(s.text, s.link.at, t) : esc(s.text); });
  const caretShown = !st.select && caretOn(t, st.typedAt);
  h += `<span class="caret" style="opacity:${caretShown ? 1 : 0}"></span>`;
  if (st.ghost && st.ghost.acceptedAt == null) h += ghost(st.ghost.text, st.ghost.at, t);
  else if (st.ghost) h += tabKey(1 - spring((t - st.ghost.acceptedAt) / 1000, 520, 24, 9));
  line.innerHTML = h;
  selband.style.opacity = st.select ? 1 : 0;
  if (st.select) selband.style.width = `${width(st.text) + 4}px`;

  // The card, at once and gone in a blink, as its window is.
  const shown = st.cards.filter((c) => t < (c.closeAt ?? Infinity) + 130).pop();
  if (shown) {
    if (cardKey !== String(shown.at)) { card.innerHTML = cardHTML(shown); cardKey = String(shown.at); }
    card.style.opacity = (seg(t, shown.at, shown.at + 90) * (shown.closeAt == null ? 1 : 1 - seg(t, shown.closeAt, shown.closeAt + 120))).toFixed(3);
    card.style.left = `${shown.x - 171}px`;
    card.style.top = `${LINE_TOP + LINE_H + 1.5}px`;
  } else card.style.opacity = 0;

  // The switcher: 6 points under the caret's line, starting 18 before it (ScopeSwitcherPlacement).
  const sw = st.sw;
  if (sw) {
    const x = sw.caretX - 18, y = LINE_TOP + LINE_H + 6;
    const panel = seg(t, sw.at, sw.at + 120) * (sw.closeAt == null ? 1 : 1 - seg(t, sw.closeAt, sw.closeAt + 100));
    const grow = sw.list ? spring((t - sw.list.at) / 1000, 438.6, 34.3) : 0;
    const { html, width: pw } = pillHTML(sw, t);
    pill.innerHTML = html;
    Object.assign(pill.style, { left: `${x}px`, top: `${y}px`, width: `${pw.toFixed(2)}px`, opacity: (panel * (1 - clamp(grow))).toFixed(3) });
    if (sw.list) {
      list.innerHTML = listHTML(sw, st.folder, t);
      Object.assign(list.style, { left: `${x}px`, top: `${y}px`, height: `${30 + 30 * FOLDERS.length + 12}px`, opacity: (panel * clamp(grow)).toFixed(3),
        transform: `scale(${(0.92 + 0.08 * grow).toFixed(4)})` });
    } else list.style.opacity = 0;
  } else { pill.style.opacity = 0; list.style.opacity = 0; }

  // The keys pressed.
  const k = keysHTML(st.keys, t);
  if (k.o > 0.002) {
    keys.innerHTML = k.html;
    Object.assign(keys.style, { opacity: k.o.toFixed(3), transform: `translateX(-50%) scale(${(0.9 + 0.1 * clamp(k.o)).toFixed(4)})` });
  } else keys.style.opacity = 0;
}

ready(render, { len: LEN, fps: FPS, frames: Math.round(LEN / (1000 / FPS)), size: SIZE, poster: held + 1300,
  moments: { opened, chosen, cardAt, held, picked, writersOpen, writersRow, done } });
