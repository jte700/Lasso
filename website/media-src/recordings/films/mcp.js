// Lasso MCP: Claude Code in a terminal, in a folder of finance files. The question is typed into its prompt; the
// agent calls Lasso's one tool (src/agent/mcp.js, `lasso`, its questions in `ask`), gets the total with its rows
// counted, and answers from it.
import { $, esc, clamp, seg, script, stage, ready } from '../kit.js';

const W = 566, H = 600, PAD = 18, LH = 19, CW = 7.83;    // SF Mono 13 px: a column is about 7.83 points
const QUESTION = 'What is the total Amount for the West region in Transactions 2025.xlsx?';
const CALL = ['lasso - lasso (MCP)(ask: ["Transactions 2025.xlsx total Amount',
  '                      where Region is West"])'];
const RESULT = ['Transactions 2025.xlsx · Sheet1 · Amount, Region is "West"', 'total 4,867,231.76, over 1,014 of 5,000 rows'];
const ANSWER = 'The West region’s Amount totals 4,867,231.76, across 1,014 of the 5,000 rows in Transactions 2025.xlsx.';
const ANSWER_LINES = ['The West region’s Amount totals 4,867,231.76, across 1,014', 'of the 5,000 rows in Transactions 2025.xlsx.'];

// ---------- the script ----------
const sc = script(17), ev = sc.ev;
sc.wait(700);
sc.type(QUESTION, 0.62);
sc.press('enter', 420);
const asked = sc.T;
sc.wait(1500);
const called = sc.T;
sc.wait(1100);
const returned = sc.T;
sc.wait(900);
const answering = sc.T;
const WORD_MS = 70;
const words = ANSWER.split(/(?<= )/);
sc.wait(words.length * WORD_MS + 3200);
const FPS = 60, LEN = Math.round(sc.T / (1000 / FPS)) * (1000 / FPS);

// ---------- the scene ----------
const style = document.createElement('style');
style.textContent = `
.term { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; border-radius: 12px; overflow: hidden; background: #16171b; color: #e6e6e6;
  font: 13px/${LH}px ui-monospace, "SF Mono", Menlo, monospace; box-shadow: 0 30px 80px rgba(0,0,0,.42), 0 8px 24px rgba(0,0,0,.24), 0 0 0 .5px rgba(0,0,0,.7), inset 0 0 0 .5px rgba(255,255,255,.14); }
.term .bar { position: absolute; left: 0; right: 0; top: 0; height: 32px; background: #222328; }
.term .ttl { position: absolute; left: 0; right: 0; top: 8px; text-align: center; font: 600 13px/16px -apple-system, system-ui; color: rgba(255,255,255,.62); }
.term .l { position: absolute; left: ${PAD}px; white-space: pre; }
.term .dim { color: #8b8d93; } .term .orange { color: #d97757; } .term .green { color: #5fd38d; } .term .b { color: #fff; font-weight: 600; }
.term .frame { position: absolute; border: 1px solid; border-radius: 6px; }
.term .cur { display: inline-block; width: ${CW}px; height: 17px; vertical-align: -3px; background: #e6e6e6; }
`;
document.head.append(style);
$('scene').innerHTML = '<div class="term" id="term"></div>';
const term = $('term');
stage({ size: [600, 600], frame: { x: -26, y: -14, w: 600, h: 600 }, focus: { x: 250, y: 300, rx: 400, ry: 360 } });

const STARS = ['✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳'];
function render(t) {
  t = ((t % LEN) + LEN) % LEN;
  const chars = ev.filter((e) => e.k === 'ch' && e.t <= t).length;
  let h = '<div class="bar"></div><i style="position:absolute;left:14px;top:9px;width:14px;height:14px;border-radius:50%;background:#ff5f57"></i>'
    + '<i style="position:absolute;left:37px;top:9px;width:14px;height:14px;border-radius:50%;background:#febc2e"></i><i style="position:absolute;left:60px;top:9px;width:14px;height:14px;border-radius:50%;background:#28c840"></i>'
    + '<div class="ttl">Finance — claude — 70×30</div>';
  // The welcome box.
  let y = 46;
  h += `<i class="frame" style="left:${PAD - 4}px;top:${y}px;width:${CW * 55}px;height:${LH * 5 + 6}px;border-color:#d97757"></i>`;
  h += `<div class="l" style="left:${PAD + 6}px;top:${y + 4}px"><span class="orange">✻</span> <span class="b">Welcome to Claude Code!</span></div>`;
  h += `<div class="l dim" style="left:${PAD + 6}px;top:${y + 4 + LH * 2}px">  /help for help, /status for your current setup</div>`;
  h += `<div class="l dim" style="left:${PAD + 6}px;top:${y + 4 + LH * 4}px">  cwd: /Users/alex/Finance</div>`;
  y += LH * 5 + 6 + LH;

  // What was asked, the tool call and its answer, then the reply word by word.
  if (t >= asked) {
    // The question as it was sent, wrapped at the terminal's width.
    const cut = QUESTION.lastIndexOf(' ', 66);
    h += `<div class="l dim" style="top:${y}px">&gt; ${esc(QUESTION.slice(0, cut))}</div><div class="l dim" style="top:${y + LH}px">  ${esc(QUESTION.slice(cut + 1))}</div>`;
    y += LH * 3;
    if (t < called) {
      const s = STARS[Math.floor((t - asked) / 120) % STARS.length];
      h += `<div class="l" style="top:${y}px"><span class="orange">${s}</span> <span class="orange">Pondering…</span> <span class="dim">(${Math.max(1, Math.floor((t - asked) / 1000))}s · esc to interrupt)</span></div>`;
    } else {
      const done = t >= returned;
      const blink = done ? 1 : 0.35 + 0.65 * (0.5 + 0.5 * Math.cos((t - called) / 1000 * Math.PI * 2.4));
      h += `<div class="l" style="top:${y}px"><span class="${done ? 'green' : 'dim'}" style="opacity:${blink.toFixed(2)}">⏺</span> <span class="b">lasso - lasso</span> (MCP)${esc(CALL[0].slice('lasso - lasso (MCP)'.length))}</div>`;
      h += `<div class="l" style="top:${y + LH}px">${esc(CALL[1])}</div>`;
      y += LH * 2;
      if (done) {
        const o = seg(t, returned, returned + 120).toFixed(2);
        h += `<div class="l" style="top:${y}px;opacity:${o}"><span class="dim">  ⎿  </span>${esc(RESULT[0])}</div>`;
        h += `<div class="l" style="top:${y + LH}px;opacity:${o}">     ${esc(RESULT[1])}</div>`;
        y += LH * 3;
      }
      if (t >= answering) {
        const n = Math.min(words.length, Math.floor((t - answering) / WORD_MS) + 1);
        let left = words.slice(0, n).join('');
        ANSWER_LINES.forEach((full, i) => {
          const part = left.slice(0, full.length + (i < ANSWER_LINES.length - 1 ? 1 : 0)).trimEnd();
          left = left.slice(Math.min(left.length, full.length + 1));
          if (part) h += `<div class="l" style="top:${y + LH * i}px">${i === 0 ? '<span style="color:#fff">⏺</span> ' : '  '}${esc(part)}</div>`;
        });
        y += LH * 3;
      } else if (done) {
        const s = STARS[Math.floor((t - returned) / 120) % STARS.length];
        h += `<div class="l" style="top:${y}px"><span class="orange">${s}</span> <span class="orange">Pondering…</span> <span class="dim">(esc to interrupt)</span></div>`;
        y += LH * 2;
      }
    }
    y += LH;
  }

  // The prompt: a box with what is being typed and the block cursor.
  const typed = t < asked ? QUESTION.slice(0, chars) : '';
  const box = Math.max(y, 46 + LH * 7);
  const cursorOn = t < asked ? true : Math.floor(t / 530) % 2 === 0;
  // A long question wraps inside the box, as the prompt does.
  const cols = 64, rows = [];
  for (let i = 0; i < Math.max(1, typed.length); i += cols) rows.push(typed.slice(i, i + cols));
  h += `<i class="frame" style="left:${PAD - 4}px;top:${box}px;width:${W - 2 * PAD + 8}px;height:${LH * rows.length + 8}px;border-color:#5b5d63"></i>`;
  rows.forEach((r, i) => {
    const last = i === rows.length - 1;
    h += `<div class="l" style="left:${PAD + 6}px;top:${box + 4 + LH * i}px">${i === 0 ? '&gt; ' : '  '}${esc(r)}${last ? `<span class="cur" style="opacity:${cursorOn ? 1 : 0}"></span>` : ''}</div>`;
  });
  h += `<div class="l dim" style="left:${PAD + 6}px;top:${box + LH * rows.length + 12}px">  ? for shortcuts</div>`;
  term.innerHTML = h;
}

ready(render, { len: LEN, fps: FPS, frames: Math.round(LEN / (1000 / FPS)), size: [600, 600], poster: answering + words.length * WORD_MS + 600,
  moments: { asked, called, returned, answering } });
