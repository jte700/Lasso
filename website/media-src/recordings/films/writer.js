// The AI writer: a new email in Outlook begins with a backslash, so Lasso's pill offers "Write with ChatGPT".
// Tab hands the prompt over and erases it; the pill says what the writer looks up until its first words arrive,
// and the answer is written in with each figure linked to its file. ⌘Z takes the answer back for the loop.
import { $, esc, clamp, seg, spring, script, measurer, caretOn, outlook, linkedWords, stage, ready } from '../kit.js';

const BODY_X = 41.5, LINE_TOP = 313, LINE_H = 20, WRAP = 500;
const width = measurer('16px Aptos');

const PROMPT = '\\Write an email about the income tax expense';
// The answer, with [[words]] for what the writer cited.
const ANSWER = 'Hi Priya,\n\nIncome tax expense was [[5,200 in the current period]], compared with [[3,200 in the prior period]], an increase of [[2,000]]. The income statement does not give a reason for the increase.\n\nBest regards,\nAlex';
const LINES = ['Thinking…', 'Searching for “income tax expense”…', 'Reading income_statement_2025.pdf…', 'Drafting…'];
const LINE_MS = 1500;

// The answer as words, each knowing whether it is cited, in the order the writer sends them.
const words = [];
for (const part of ANSWER.split(/(\[\[[^\]]+\]\])/)) {
  const cited = part.startsWith('[[');
  const text = cited ? part.slice(2, -2) : part;
  for (const w of text.split(/(?<=\s)/)) if (w) words.push({ w, cited, group: cited ? part : null });
}

// ---------- the script ----------
const sc = script(11), ev = sc.ev;
sc.wait(700);
sc.type(PROMPT, 0.82);
const typed = sc.T;
sc.press('tab', 650);
const handed = sc.T;
sc.wait(LINE_MS * LINES.length - 300);
sc.press('answer', 0);
const answered = sc.T;
const WORD_MS = 52;
sc.wait(words.length * WORD_MS + 2600);
sc.press('undo', 0);
sc.wait(1300);
const FPS = 60, LEN = Math.round(sc.T / (1000 / FPS)) * (1000 / FPS);
const promptAt = ev.filter((e) => e.k === 'ch')[1].t;   // the pill comes once the backslash has a word after it

// ---------- the scene ----------
$('scene').innerHTML = outlook({ w: 700, h: 700, subject: 'Income tax expense', to: ['Priya Raman'],
  body: `<div id="flow" style="width:${WRAP}px;white-space:pre-wrap"></div>` })
  + '<div class="wpill" id="pill"></div>';
const flow = $('flow'), pill = $('pill');
stage({ size: [600, 600], frame: { x: -26, y: -14, w: 600, h: 600 }, focus: { x: 250, y: 380, rx: 330, ry: 290 } });

// The thinking line's letters rise in, blurred, and then a wave of brightness runs through them (ThinkingMotion).
const ease = (x) => 1 - Math.pow(1 - x, 3);
function thinking(text, elapsed) {
  const scale = 13 / 30;
  return [...text].map((ch, i) => {
    const p = ease(clamp((elapsed - i * 18) / 280));
    const local = elapsed - 1000 * 0.07 * i;
    let wave = 1;
    if (local > 0) {
      const ph = (local % 1600) / 1600, e = (x) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);
      wave = ph < 0.5 ? 1 - 0.7 * e(ph * 2) : 0.3 + 0.7 * e((ph - 0.5) * 2);
    }
    return `<span style="opacity:${(p * wave).toFixed(3)};transform:translateY(${(8 * scale * (1 - p)).toFixed(2)}px);filter:blur(${(4 * scale * (1 - p)).toFixed(2)}px)">${esc(ch)}</span>`;
  }).join('');
}

function render(t) {
  t = ((t % LEN) + LEN) % LEN;
  const chars = ev.filter((e) => e.k === 'ch' && e.t <= t).length;
  const lastKey = ev.filter((e) => e.t <= t && (e.k === 'ch' || e.k === 'tab' || e.k === 'undo')).pop();
  const typedAt = lastKey ? lastKey.t : -1e9;
  let h = '', caretX = BODY_X, caretY = LINE_TOP;

  if (t < handed) h = esc(PROMPT.slice(0, chars));
  else if (t >= answered && t < LEN - 1300) {
    // Words arrive one after another; cited ones become pills as their last word lands.
    const n = Math.floor((t - answered) / WORD_MS) + 1;
    let i = 0;
    while (i < Math.min(n, words.length)) {
      const w = words[i];
      if (w.cited) {
        let j = i; while (j < words.length && words[j].group === w.group) j++;
        const text = words.slice(i, Math.min(j, n)).map((x) => x.w).join('');
        h += j <= n ? linkedWords(text.trimEnd(), answered + (j - 1) * WORD_MS, t) + esc(text.slice(text.trimEnd().length)) : esc(text);
        i = j;
      } else { h += esc(w.w); i++; }
    }
  }
  const caret = `<span class="caret" style="opacity:${caretOn(t, typedAt) ? 1 : 0}"></span>`;
  flow.innerHTML = h + caret;
  if (t < handed) caretX = BODY_X + width(PROMPT.slice(0, chars));

  // The pill: offered under the prompt, then the writer's thinking line, gone as the first words land.
  const shown = t < handed ? spring((t - promptAt) / 1000, 380, 30) : 1;
  const gone = seg(t, answered - 60, answered + 160);
  const o = clamp(shown) * (1 - gone);
  if (o > 0.001 && t >= promptAt) {
    let inner = '<i class="logo"></i>';
    if (t < handed) inner += '<span class="say">Write with ChatGPT</span><span class="key">⇥</span>';
    else {
      const k = Math.min(LINES.length - 1, Math.floor((t - handed) / LINE_MS));
      const prev = k > 0 && t - handed - k * LINE_MS < 150 ? LINES[k - 1] : null;
      inner += `<span class="say think">${thinking(LINES[k], t - handed - k * LINE_MS)}</span><span class="key">esc</span>`;
      if (prev) { /* the line it replaces leaves upward in 0.15 s; the new one covers it */ }
    }
    if (pill.dataset.k !== inner) { pill.innerHTML = inner; pill.dataset.k = inner; }
    const anchor = BODY_X;
    pill.style.left = `${anchor - 14}px`;
    pill.style.top = `${caretY + LINE_H + 8}px`;
    pill.style.opacity = o.toFixed(3);
    pill.style.transform = `scale(${(0.86 + 0.14 * clamp(shown, 0, 1.06)).toFixed(4)})`;
  } else pill.style.opacity = 0;
}

ready(render, { len: LEN, fps: FPS, frames: Math.round(LEN / (1000 / FPS)), size: [600, 600], poster: answered + words.length * WORD_MS + 600,
  moments: { typed, handed, answered } });
