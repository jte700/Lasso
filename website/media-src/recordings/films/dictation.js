// Dictation: a reply spoken into Outlook. macOS draws its microphone under the caret and Lasso's pill sits beside it,
// its waves following the voice (DictationPill.swift, 132 x 36). After "…for the period was" the pill's glass springs
// out into the card with the income statement's figure; saying "tab" puts 5,200 in as a link, the card folds back
// into the pill, and the dictation goes on.
import { $, esc, clamp, seg, mix, spring, outlook, cardHTML, linkedWords, quoted, MASCOT, stage, ready } from '../kit.js';

const BODY_X = 41.5, LINE_TOP = 313, LINE_H = 20, WRAP = 500;


const income = {
  file: 'Income-Statement.xlsx', icon: 'xlsx', tab: 'Statement',
  cols: [['A', 'CAD'], ['B', 'Current\nperiod'], ['C', 'Prior\nperiod'], ['D', 'Change'], ['E', 'Note']],
  rows: [[14, 'Income tax expense', '5,200', '3,200', '2,000', '7'], [15, 'Net income', '16,500', '15,700', '800', ''],
    [12, 'Income before tax', '21,700', '18,900', '2,800', ''], [10, 'Operating expenses', '41,300', '39,800', '1,500', '5'],
    [9, 'Revenue', '63,000', '58,700', '4,300', '4']],
};
const offered = [
  { sheet: income, label: 'Income tax expense · Current period', value: '5,200', col: 'B', cell: 'B14' },
  { sheet: income, label: 'Income tax expense · Prior period', value: '3,200', col: 'C', cell: 'C14' },
  { sheet: { ...income, file: 'tax_provision_2025.xlsx', tab: 'Provision' }, label: 'Current tax · 2025', value: '4,100', col: 'B', cell: 'B8' },
];

// ---------- what is said, and when its words reach the field ----------
// Each phrase: when speaking starts, its words, and how long each takes to say. Dictation types a word about
// a third of a second after it is said.
const said = [];
let T = 1100;
function speak(words, pace = 300) {
  const start = T;
  for (const w of words) { said.push({ w, at: T + 320 }); T += pace * (0.75 + 0.5 * ((w.length % 5) / 5)); }
  const end = T;
  return { start, end };
}
const ON = 500;                                           // dictation starts: the microphone and the pill appear
const p1 = speak(['Income', ' tax', ' expense', ' for', ' the', ' period', ' was']);
const cardAt = said[said.length - 1].at + 520;
T = cardAt + 1250;
const sayTab = { start: T, end: T + 380 };                // "tab", heard, never typed
const TAB = sayTab.end + 260;
T = TAB + 900;
const p2 = speak([',', ' up', ' from', ' 3,200', ' last', ' year.'], 290);
const OFF = said[said.length - 1].at + 1500;              // dictation stops
const LEN = Math.round((OFF + 1400) / (1000 / 60)) * (1000 / 60);
const voices = [p1, sayTab, p2];

// How loud the voice is at time t, 0 to 1: syllables over each spoken stretch, quiet between.
function level(t) {
  for (const v of voices) {
    if (t >= v.start - 40 && t <= v.end + 120) {
      const u = (t - v.start) / 1000;
      const syl = 0.5 + 0.5 * Math.sin(u * 2 * Math.PI * 4.2) * Math.sin(u * 2 * Math.PI * 1.3 + 0.7);
      return clamp(0.25 + 0.7 * syl) * seg(t, v.start - 40, v.start + 60) * (1 - seg(t, v.end, v.end + 120));
    }
  }
  return 0;
}

// ---------- the scene ----------
$('scene').innerHTML = outlook({ w: 700, h: 700, subject: 'Re: Tax provision', to: ['Priya Raman'],
  body: `<div class="ln">Hi Priya,</div><div class="ln"></div><div id="flow" style="width:${WRAP}px;white-space:pre-wrap;min-height:40px"></div>`
    + '<div class="ln"></div><div class="ln">Best,</div><div class="ln">Alex</div>'
    + quoted({ from: 'Priya Raman', email: 'priya@riverbend.co', sent: 'Thursday, 4 December 2026 at 16:12', to: 'Alex Rivera', subject: 'Tax provision',
      lines: ['Hi Alex,', '', 'What did income tax expense come to this period?', '', 'Thanks,', 'Priya'] }) })
  + '<div class="lg" id="glass" style="opacity:0;border-radius:18px"></div><div id="waves" class="sys" style="opacity:0"></div>'
  + '<div class="card" id="card"></div><div id="mic" class="sys"></div>';
const flow = $('flow'), glass = $('glass'), waves = $('waves'), card = $('card'), mic = $('mic');
stage({ size: [600, 600], frame: { x: -26, y: -14, w: 600, h: 600 }, focus: { x: 250, y: 420, rx: 340, ry: 290 } });

// The microphone macOS draws under the caret: 30 points wide, its top 5 under the line.
mic.innerHTML = '<i></i><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="8.5" y="3" width="7" height="12" rx="3.5" fill="currentColor" stroke="none"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/></svg>';
Object.assign(mic.style, { width: '30px', height: '24px', borderRadius: '12px', display: 'grid', placeItems: 'center', color: '#0a84ff' });
waves.innerHTML = `<span style="position:absolute;left:14px;top:11.5px;width:13px;height:13px;color:var(--second)">${MASCOT}</span>`
  + Array.from({ length: 15 }, (_, i) => `<i style="position:absolute;left:${36 + i * 5.5}px;width:3px;border-radius:1.5px;background:var(--label);opacity:.82"></i>`).join('');
Object.assign(waves.style, { width: '132px', height: '36px' });
const bars = [...waves.querySelectorAll('i')];
const taper = (i) => 0.35 + 0.65 * Math.sin(Math.PI * (i + 0.5) / 15);

const CARD_W = 760, CARD_H = 384;
let cardShown = '';
function render(t) {
  t = ((t % LEN) + LEN) % LEN;

  // The words typed so far, with 5,200 put in as a link where "tab" was said.
  const typed = said.filter((s) => s.at <= t);
  const before = typed.filter((s) => s.at < TAB).map((s) => s.w).join('');
  const after = typed.filter((s) => s.at >= TAB).map((s) => s.w).join('');
  const caretOn = t > ON && t < OFF + 200;
  let h = esc(before ? before + ' ' : '');
  if (t >= TAB) h += linkedWords('5,200', TAB, t);
  h += esc(after) + `<span class="caret" id="caret" style="opacity:${caretOn ? 1 : 0}"></span>`;
  flow.innerHTML = h;
  const c = $('caret');
  const caret = { x: BODY_X + c.offsetLeft, y: LINE_TOP + c.offsetTop };
  const lineBottom = caret.y + LINE_H;

  // The microphone, centred on the caret, swelling a little with the voice.
  const lv = level(t);
  const mOn = seg(t, ON, ON + 180) * (1 - seg(t, OFF, OFF + 220));
  const dark = document.documentElement.dataset.theme === 'dark';
  Object.assign(mic.style, { left: `${caret.x - 15}px`, top: `${lineBottom + 5}px`, opacity: mOn.toFixed(3),
    background: dark ? 'rgba(52,52,54,.92)' : 'rgba(255,255,255,.94)',
    boxShadow: `0 4px 14px rgba(0,0,0,${dark ? 0.5 : 0.18}), 0 0 0 .5px rgba(0,0,0,.14), 0 0 0 ${(3 * lv).toFixed(2)}px rgba(10,132,255,${(0.22 * lv).toFixed(3)})`,
    transform: `scale(${(0.9 + 0.1 * mOn).toFixed(3)})` });

  // The pill sits past the microphone, a word ahead while words arrive, and springs after the caret.
  const lastWord = typed[typed.length - 1];
  const lead = lastWord && t - lastWord.at < 1500 ? Math.min(72, 7 * lastWord.w.length) * (1 - seg(t, lastWord.at + 900, lastWord.at + 1500)) : 0;
  const pill = { x: caret.x + 21 + lead, y: lineBottom + 1, w: 132, h: 36 };
  const cardBox = { x: caret.x - 171, y: lineBottom + 1.5 + 12, w: CARD_W, h: CARD_H };
  const expand = t >= cardAt ? spring((t - cardAt) / 1000, 420, 36) : 0;
  const collapse = t >= TAB ? spring((t - TAB) / 1000, 390, 30) : 0;
  const g = clamp(expand - collapse, -0.05, 1.05);
  const appear = spring((t - ON) / 1000, 300, 22) * (1 - seg(t, OFF, OFF + 260));
  const box = { x: mix(pill.x, cardBox.x, g), y: mix(pill.y, cardBox.y, g), w: mix(pill.w, cardBox.w, g), h: mix(pill.h, cardBox.h, g) };
  Object.assign(glass.style, { left: `${box.x.toFixed(2)}px`, top: `${box.y.toFixed(2)}px`, width: `${box.w.toFixed(2)}px`, height: `${box.h.toFixed(2)}px`,
    opacity: clamp(appear).toFixed(3), transform: `scale(${(0.7 + 0.3 * clamp(appear, 0, 1.1)).toFixed(4)})`, transformOrigin: '0 50%' });

  // The waves: the voice's loudness over fifteen bars, gone while the card is up.
  const wo = clamp(appear) * (1 - clamp(g * 3));
  Object.assign(waves.style, { left: `${pill.x}px`, top: `${pill.y}px`, opacity: wo.toFixed(3), filter: `blur(${(3 * (1 - clamp(wo * 1.2))).toFixed(2)}px)`,
    transform: `scale(${(0.7 + 0.3 * clamp(appear, 0, 1.1)).toFixed(4)})`, transformOrigin: '0 50%' });
  bars.forEach((b, i) => {
    const wob = 0.55 + 0.45 * Math.sin(t / 1000 * (9 + i * 1.7) + i * 2.1);
    const quiet = 3 + 2.2 * (0.5 + 0.5 * Math.sin(t / 1000 * 2.6 - i * 0.55)) * taper(i);
    const hh = Math.max(quiet, 3 + 17 * lv * taper(i) * wob);
    b.style.height = `${hh.toFixed(2)}px`; b.style.top = `${(18 - hh / 2).toFixed(2)}px`;
  });

  // The card fades in on the grown glass, and out as it folds back.
  const co = clamp(seg(t, cardAt + 150, cardAt + 270)) * (1 - seg(t, TAB, TAB + 120));
  if (co > 0) {
    if (!cardShown) { card.innerHTML = cardHTML({ rows: offered, sel: 0 }); cardShown = 'y'; }
    Object.assign(card.style, { left: `${cardBox.x}px`, top: `${cardBox.y - 12}px`, opacity: co.toFixed(3), filter: `blur(${(3 * (1 - co)).toFixed(2)}px)` });
    glass.style.opacity = (clamp(appear) * (1 - co)).toFixed(3);
  } else card.style.opacity = 0;
}

ready(render, { len: LEN, fps: 60, frames: Math.round(LEN / (1000 / 60)), size: [600, 600], poster: cardAt + 900,
  moments: { cardAt, sayTab: sayTab.start, TAB, OFF } });
