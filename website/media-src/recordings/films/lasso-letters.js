// The waitlist email's picture: "Lasso" builds out of tumbling letters while three mascots leap in and hop to their
// seats, as "Loop" does on its page (assets/js/loop-mark.js: the same springs, hops, colours and follow-through, in
// the same 960 by 540 stage units). A 6-second loop that begins and ends on the finished logo, so a mail app that
// shows only the first picture shows that, and between them sends everything off and builds it again, as pressing
// "Loop" does. Light and dark stand on the email's card colours. `node render.mjs letters` makes the GIFs.
import { $, dark, ready } from '../kit.js';

document.head.insertAdjacentHTML('beforeend', '<style>@font-face { font-family: Figtree; src: url("/figtree.ttf"); font-weight: 300 900; }</style>');
await import('/assets/js/motion.js');
const K = window.LassoMotion;
const { prog, wrap, ease, spring, look2, blink, M, leap, land, idle, live, drawMascot, SIT } = K;

const PAGE = dark ? '#111111' : '#ffffff';
const INK = dark ? '#ffffff' : '#000000';
const FPS = 25, LEN = 6;
const T_OUT = 0.9;            // the finished logo is sent off
const T_IN = T_OUT + 0.42;    // and the next one begins to build
const U_OUT = LEN - T_IN + T_OUT; // that sending off, in the leaving logo's own time
const VIEW = { x: 150, y: 48, w: 660, h: 330 };

// ------------------------------------------------------------------ the word
const WORD = 'Lasso';
const FS = 190;
const FONT = `800 ${FS}px Figtree, system-ui, sans-serif`;
const TRACK = -6;
const BASE_Y = 326;
let adv = [], asc = [], lx = [], mid = 0;
function measure() {
  const cv = document.createElement('canvas').getContext('2d');
  cv.font = FONT;
  adv = [...WORD].map((c) => cv.measureText(c).width);
  asc = [...WORD].map((c) => cv.measureText(c).actualBoundingBoxAscent);
  const m = cv.measureText('L');
  mid = ((m.fontBoundingBoxAscent ?? FS * 0.95) - (m.fontBoundingBoxDescent ?? FS * 0.25)) / 2;
  const lw = adv.reduce((a, b) => a + b, 0) + TRACK * (WORD.length - 1);
  lx = [];
  let x = 480 - lw / 2;
  for (const a of adv) { lx.push(x); x += a + TRACK; }
}
const top = (i) => BASE_Y - asc[i];
const cx = (i) => lx[i] + adv[i] / 2;

// Each letter comes from its own side, turning, and goes off another way.
const FROM = [[-560, -260, -150], [-90, 430, 170], [40, -440, -160], [150, 430, 150], [600, 180, 140]];
const AWAY = [[-160, -680, -220], [-40, 700, 200], [10, -700, -190], [90, 690, 210], [220, -680, 230]];
function letter(u, i, out) {
  const q = u - (0.02 + i * 0.075);
  if (q < 0) return null;
  const p = spring(q, { k: 190, c: 14 });
  const pr = spring(q, { k: 160, c: 12 });
  const ps = spring(q, { k: 260, c: 16 });
  let dx = FROM[i][0] * (1 - p), dy = FROM[i][1] * (1 - p), r = FROM[i][2] * (1 - pr);
  if (out != null) {
    const o = ease.inCubic(prog(u, out + i * 0.035, out + i * 0.035 + 0.3));
    if (o >= 1) return null;
    dx += AWAY[i][0] * o; dy += AWAY[i][1] * o; r += AWAY[i][2] * o;
  }
  return { x: cx(i) + dx, y: BASE_Y - mid + dy, r, s: 0.5 + 0.5 * ps };
}

// ------------------------------------------------------------------ the three mascots
const PINK = '#ff9cc6', LEMON = '#ffd45e';
const HS = 120, PS = 98, LS = 90;
// Seats: on the a, then the last o; in front of the L's foot, then on its top; beside the word, then on the first s.
const onA = (s) => [cx(1), top(1) - s * SIT + 4];
const onO = (s) => [cx(4) + 4, top(4) - s * SIT + 4];
const onL = (s) => [lx[0] + adv[0] * 0.2, top(0) - s * SIT + 4];
const besideL = (s) => [lx[0] + adv[0] * 0.66, BASE_Y - s * 0.52];
const besideO = (s) => [lx[4] + adv[4] + s * 0.3, BASE_Y - s * SIT];
const onS = (s) => [cx(2) + 2, top(2) - s * SIT + 4];

// Leaps in from a to the first seat, then hops to the second.
function arrive(u, st, { at, first, hop, seated, from, seat1, seat2, rise1, rise2, spin }) {
  if (u < at) { st.o = 0; return st; }
  if (u < first) return leap(st, u, at, first, from, seat1, rise1, st.s, st.s, spin);
  if (u < hop) { [st.x, st.y] = seat1; return land(st, u, first); }
  if (u < seated) return leap(st, u, hop, seated, seat1, seat2, rise2, st.s, st.s);
  [st.x, st.y] = seat2;
  return land(st, u, seated);
}
const IDLE = 3.2;
const LIFE = [
  { hop: 5.2, blink: [4.1, 0.6], look: [3.3, 0.9], last: [0, 0] },
  { hop: 1.9, blink: [5.3, 1.2], look: [4.4, 0.2], last: [2, -1] },
  { hop: 7.6, blink: [4.7, 2.0], look: [3.9, 1.5], last: [-2, 1] },
];
function heroIn(u) {
  const st = M({ s: HS });
  st.blink = blink(u, [1.32, 2.52]);
  arrive(u, st, { at: 0.2, first: 0.6, hop: 1.04, seated: 1.32, from: [1060, -110], seat1: onA(HS), seat2: onO(HS), rise1: 30, rise2: 74, spin: -360 });
  if (st.o < 0.5) return st;
  st.happy = u > 1.04 && u < 1.64 ? 1 : 0;
  const air = Math.sin(Math.PI * prog(u, 2.34, 2.62));
  st.y -= 30 * air;
  const q = K.thud(u, 2.62, 2.6, 8) * 0.16 - 0.1 * Math.sin(Math.PI * prog(u, 2.24, 2.34));
  st.sx *= 1 + q; st.sy *= 1 - q;
  st.look = look2(u, [[0.94, [-3, 1]], [1.64, [2, 0]], [2.14, [0, -2]], [2.74, [0, 0]]]);
  return idle(st, u - IDLE, 0, LIFE[0]);
}
function pinkIn(u) {
  const st = M({ s: PS, color: PINK });
  st.blink = blink(u, [1.52]);
  arrive(u, st, { at: 0.2, first: 0.58, hop: 1.04, seated: 1.32, from: [-100, 640], seat1: besideL(PS), seat2: onL(PS), rise1: 170, rise2: 40, spin: 360 });
  st.look = look2(u, [[1.04, [3, 0]], [2.04, [2, -1]]]);
  return idle(st, u - IDLE, 1, LIFE[1]);
}
function lemonIn(u) {
  const st = M({ s: LS, color: LEMON });
  st.blink = blink(u, [1.74]);
  arrive(u, st, { at: 0.2, first: 0.56, hop: 1.14, seated: 1.46, from: [1080, 480], seat1: besideO(LS), seat2: onS(LS), rise1: 150, rise2: 96, spin: -360 });
  st.look = look2(u, [[1.24, [-3, 0]], [2.24, [-2, 1]]]);
  return idle(st, u - IDLE, 2, LIFE[2]);
}
// Each leaps off its own way, from wherever it was.
const OFF = [[[1060, -110], 80, 0.34, 360], [[-140, 420], 80, 0.32, -200], [[1120, 160], 90, 0.36, 220]];
const IN = [heroIn, pinkIn, lemonIn];
function mascotIn(j, u, out) {
  if (out == null || u < out) return IN[j](u);
  const from = IN[j](out);
  const [to, h, d, spin] = OFF[j];
  if (from.o < 0.5 || u >= out + d) return M({ o: 0, color: from.color });
  const st = M({ s: from.s, color: from.color, blink: from.blink, look: from.look, happy: 1 });
  return leap(st, u, out, out + d, [from.x, from.y], to, h, from.s, from.s, spin);
}

// ------------------------------------------------------------------ a frame
// Which logo plays at a moment of the loop: the one leaving, until the next begins.
const at = (t) => { const T = wrap(t, LEN); return T < T_IN ? { u: T + LEN - T_IN, out: U_OUT } : { u: T - T_IN, out: null }; };
// live() breathes and sways at its own rates; here they are rounded to whole cycles of the loop, so it has no seam.
const PHASE = [0, 1.7, 3.1];
function mascotAt(j, T) {
  const raw = (t) => { const b = at(t); return mascotIn(j, b.u, b.out); };
  const st = live(raw, T, PHASE[j]);
  const t0 = T + 23.04, w = 2 * Math.PI;
  const was = Math.sin(w * 1.15 * t0 + PHASE[j]);
  st.sy /= 1 + 0.022 * was; st.sx /= 1 - 0.014 * was;
  st.rot -= 2.2 * Math.sin(w * 0.55 * t0 + 0.8 + PHASE[j]);
  const br = Math.sin((w * Math.round(1.15 * LEN) * T) / LEN + PHASE[j]);
  st.sy *= 1 + 0.022 * br; st.sx *= 1 - 0.014 * br;
  st.rot += 2.2 * Math.sin((w * Math.round(0.55 * LEN) * T) / LEN + 0.8 + PHASE[j]);
  return st;
}
function drawScene(c, T) {
  const b = at(T);
  c.font = FONT;
  c.textBaseline = 'alphabetic';
  c.textAlign = 'left';
  c.fillStyle = INK;
  [...WORD].forEach((ch, i) => {
    const l = letter(b.u, i, b.out);
    if (!l) return;
    c.save();
    c.translate(l.x, l.y);
    c.rotate((l.r * Math.PI) / 180);
    c.scale(l.s, l.s);
    c.fillText(ch, -(adv[i] - 0.01 * FS) / 2, mid);
    c.restore();
  });
  [0, 1, 2].forEach((j) => drawMascot(c, mascotAt(j, T)));
}

const stageEl = $('stage');
stageEl.style.width = `${VIEW.w}px`;
stageEl.style.height = `${VIEW.h}px`;
const dpr = window.devicePixelRatio || 1;
const layer = () => Object.assign(document.createElement('canvas'), { width: VIEW.w * dpr, height: VIEW.h * dpr });
const canvas = layer(), sum = layer(), one = layer();
canvas.style.cssText = `position: absolute; inset: 0; width: ${VIEW.w}px; height: ${VIEW.h}px;`;
stageEl.append(canvas);
const ctx = canvas.getContext('2d'), sctx = sum.getContext('2d'), octx = one.getContext('2d');
const toStage = (c) => c.setTransform(dpr, 0, 0, dpr, -VIEW.x * dpr, -VIEW.y * dpr);

// While things move fast each frame averages several moments, as the page's motion blur does.
const SUB = 10, STEP = 0.4 / FPS / (SUB - 1);
const fast = (T) => T > T_OUT - 0.02 && T < T_IN + 3.05;
function render(ms) {
  const T = wrap(ms / 1000, LEN) + LEN; // a whole loop on, so what moves can look back past the loop's start
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = PAGE;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!fast(T - LEN)) { toStage(ctx); drawScene(ctx, T); return; }
  sctx.globalCompositeOperation = 'source-over';
  sctx.clearRect(0, 0, sum.width, sum.height);
  sctx.globalCompositeOperation = 'lighter';
  sctx.globalAlpha = 1 / SUB;
  for (let k = 0; k < SUB; k++) {
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, one.width, one.height);
    toStage(octx);
    drawScene(octx, T - k * STEP);
    sctx.drawImage(one, 0, 0);
  }
  sctx.globalAlpha = 1;
  ctx.drawImage(sum, 0, 0);
}

await document.fonts.load(FONT);
measure();
ready(render, { len: LEN * 1000, fps: FPS, frames: Math.round(LEN * FPS), size: [VIEW.w, VIEW.h], poster: 0, moments: { out: T_OUT * 1000, build: T_IN * 1000 } });
