// The link preview (og:video), what Messages plays in the bubble when mylasso.ca is sent: Lasso's mascot hops off the
// L as the logo flies apart, leaps into a folder that pops up, the folder hops, swells and bursts, and "Lasso" tumbles out of it on the springs "Loop" builds with on its
// page (assets/js/loop-mark.js) while the mascot is flung out and lands on the L. Drawn with the site's own motion
// (assets/js/motion.js: springs, hops, landings, jelly follow-through) and its light theme, 1200 by 630, a 6-second
// loop that begins and ends on the finished logo, so a player that stops still shows it. Rendered by
// `node render.mjs og` to website/og/preview.mp4 and preview.png.
import { $, ready } from '../kit.js';

document.head.insertAdjacentHTML('beforeend', '<style>@font-face { font-family: Figtree; src: url("/figtree.ttf"); font-weight: 300 900; }'
  + '#og { position: absolute; inset: 0; width: 100%; height: 100%; }</style>');
await import('/assets/js/motion.js');
const K = window.LassoMotion;
const { clamp, lerp, prog, wrap, ease, spring, chain, blink, M, leap, land, thud, kick, hash, live, drawMascot, roundRect, SIT } = K;

const W = 1200, H = 630, FPS = 30, LEN = 6;
const INK = '#161618', SKY = '#8ec5f4', POP = '#2a6db0';

// ------------------------------------------------------------------ moments (seconds into the loop)
const T_EXIT = 0.8;   // the finished logo leaves, as "Loop" does when pressed
const T_FIN = 1.05;   // the folder pops up
const T_HOP = 0.7, T_DOWN = 1.08; // the mascot hops off the L to the ground beside the folder
const T_J0 = 1.4;     // and leaps in, flipping
const T_J1 = 1.92;    // reaches the folder's mouth
const T_IN = 2.08;    // and is inside
const HOPS = [[2.3, 0.2, 16], [2.58, 0.22, 26]]; // the folder hops: start, time in the air, height
const T_SHAKE = 2.8;  // swells and shakes
const T_B = 3.0;      // bursts
const T_OUT = 3.06;   // the mascot is flung out
const T_LAND = 3.66;  // and lands on the L

// ------------------------------------------------------------------ the word, as "Loop" is set on its page
const WORD = 'Lasso';
const FS = 212;
const FONT = `800 ${FS}px Figtree, system-ui, sans-serif`;
const TRACK = -5;
const BASE_Y = 448;
const SHIFT = 22; // the word sits a little right, so it and the mascot on its L are centred together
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
  let x = W / 2 + SHIFT - lw / 2;
  for (const a of adv) { lx.push(x); x += a + TRACK; }
}
const cx = (i) => lx[i] + adv[i] / 2;

// ------------------------------------------------------------------ the folder, standing on the word's baseline
const F = { x: W / 2, w: 300, h: 216, tab: 26 };
const FY = BASE_Y - F.h / 2; // its middle, where the letters and the mascot come out
const BACK = '#c4a566', FRONT_TOP = '#ead3a0', FRONT = '#d7bd85', EDGE = 'rgba(255, 255, 255, .55)';
const FRONT_H = 0.7;

function folderAt(u) {
  if (u < T_FIN || u >= T_B) return null;
  const q = u - T_FIN;
  const f = { x: F.x, y: BASE_Y, s: spring(q, { k: 300, c: 14 }), rot: -10 * (1 - spring(q, { k: 200, c: 12 })), sx: 1, sy: 1, open: 0, lift: 0 };
  // The mascot lands inside: a squash, the papers jump and the front opens for it.
  const d = thud(u, T_IN, 2.6, 7) * 0.2;
  f.sx *= 1 + d; f.sy *= 1 - d;
  f.open = 0.32 * Math.sin(Math.PI * prog(u, T_J1 - 0.12, T_IN + 0.16));
  f.lift = 22 * Math.max(0, kick(u, T_IN, 2.4, 5));
  // Something is in there: two hops, crouching before each and squashing on landing.
  for (const [t0, air, h] of HOPS) {
    const crouch = Math.sin(Math.PI * prog(u, t0 - 0.08, t0));
    const up = Math.sin(Math.PI * prog(u, t0, t0 + air));
    f.y -= h * up;
    const s = thud(u, t0 + air, 2.6, 8) * 0.16 - 0.1 * crouch + 0.06 * up;
    f.sx *= 1 - s * 0.6; f.sy *= 1 + s;
    f.lift += 10 * up;
  }
  // Then it swells and shakes harder until it gives, squashing down just before.
  const sw = ease.inCubic(prog(u, T_SHAKE, T_B));
  f.s *= 1 + 0.12 * sw;
  f.x += sw * 8 * Math.sin(2 * Math.PI * 23 * u);
  f.rot += sw * 5 * Math.sin(2 * Math.PI * 17 * u + 1);
  f.open += sw * 0.18 * Math.abs(Math.sin(2 * Math.PI * 9 * u));
  const a = Math.sin((Math.PI / 2) * prog(u, T_B - 0.12, T_B));
  f.sx *= 1 + 0.1 * a; f.sy *= 1 - 0.12 * a;
  return f;
}

// The parts, each in the folder's own units with its foot at 0,0.
function backPath(c) {
  const { w, h, tab } = F;
  roundRect(c, -w / 2, -h + tab, w, h - tab, 16);
  c.fill();
  c.beginPath();
  c.moveTo(-w / 2, -h + tab + 16);
  c.lineTo(-w / 2, -h + 10);
  c.quadraticCurveTo(-w / 2, -h, -w / 2 + 10, -h);
  c.lineTo(-w / 2 + 0.34 * w, -h);
  c.quadraticCurveTo(-w / 2 + 0.34 * w + 8, -h, -w / 2 + 0.34 * w + 14, -h + 8);
  c.lineTo(-w / 2 + 0.34 * w + 26, -h + tab + 16);
  c.closePath();
  c.fill();
}
function drawBack(c) { c.fillStyle = BACK; backPath(c); }
const PAPERS = [{ x: -10, top: -F.h + F.tab + 12, rot: -3.5 }, { x: 14, top: -F.h + F.tab + 22, rot: 3 }];
function drawPaper(c, p) {
  const pw = F.w * 0.76, ph = F.h * 0.72;
  c.save();
  c.translate(p.x, p.top + ph / 2);
  c.rotate((p.rot * Math.PI) / 180);
  c.fillStyle = '#ffffff';
  c.strokeStyle = 'rgba(22, 22, 24, .1)';
  c.lineWidth = 1.5;
  roundRect(c, -pw / 2, -ph / 2, pw, ph, 6);
  c.fill(); c.stroke();
  c.fillStyle = 'rgba(22, 22, 24, .12)';
  for (let k = 0; k < 4; k++) { roundRect(c, -pw / 2 + 22, -ph / 2 + 22 + k * 15, (k === 3 ? 0.4 : 0.72) * pw, 6, 3); c.fill(); }
  c.restore();
}
function drawFront(c, open = 0) {
  const { w, h } = F;
  const fh = h * FRONT_H;
  c.save();
  c.scale(1, 1 - open); // opening tips the front forward, so from here it looks shorter
  const g = c.createLinearGradient(0, -fh, 0, 0);
  g.addColorStop(0, FRONT_TOP); g.addColorStop(1, FRONT);
  c.fillStyle = g;
  roundRect(c, -w / 2, -fh, w, fh, 16);
  c.fill();
  c.strokeStyle = EDGE; c.lineWidth = 2;
  c.beginPath(); c.moveTo(-w / 2 + 14, -fh + 1.5); c.lineTo(w / 2 - 14, -fh + 1.5); c.stroke();
  c.restore();
}
function shadow(c, x, s, a) {
  if (a <= 0.01) return;
  const g = c.createRadialGradient(x, BASE_Y + 4, 0, x, BASE_Y + 4, F.w * 0.62 * s);
  g.addColorStop(0, `rgba(22, 22, 24, ${0.16 * a})`); g.addColorStop(1, 'rgba(22, 22, 24, 0)');
  c.save(); c.translate(0, BASE_Y + 4); c.scale(1, 0.12); c.translate(0, -(BASE_Y + 4));
  c.fillStyle = g; c.beginPath(); c.arc(x, BASE_Y + 4, F.w * 0.62 * s, 0, 2 * Math.PI); c.fill();
  c.restore();
}
function inFolder(c, f, then) {
  c.save();
  c.translate(f.x, f.y);
  c.rotate((f.rot * Math.PI) / 180);
  c.scale(f.s * f.sx, f.s * f.sy);
  then(c);
  c.restore();
}

// ------------------------------------------------------------------ the burst
// The folder comes apart: its back, its front and its papers fly off turning and fall away.
const PIECES = [
  { part: 'back', c: [0, -F.h / 2], v: [-980, -380], w: -6.2, g: 2600 },
  { part: 'front', c: [0, -F.h * FRONT_H / 2], v: [1020, -260], w: 7.2, g: 2600 },
  { part: 'paper', i: 0, c: [-10, -F.h * 0.5], v: [-620, -760], w: -4.4, g: 1800 },
  { part: 'paper', i: 1, c: [14, -F.h * 0.45], v: [660, -820], w: 5.2, g: 1800 },
];
const SPARKS = Array.from({ length: 14 }, (_, i) => ({ a: (i / 14) * 2 * Math.PI + (hash(i + 3) - 0.5) * 0.3, d: 250 + 90 * hash(i + 11), c: [SKY, POP, '#d7bd85'][i % 3] }));
function drawBurst(c, u) {
  const q = u - T_B;
  if (q < 0 || q > 1.2) return;
  const scale = 1.12; // the size the folder had swollen to
  // A flash, then a ring that runs out from it.
  const fa = 1 - prog(q, 0.04, 0.3);
  if (fa > 0) {
    const r = 240 * ease.outCubic(prog(q, 0, 0.18));
    const g = c.createRadialGradient(F.x, FY, 0, F.x, FY, Math.max(1, r));
    g.addColorStop(0, `rgba(255, 255, 255, ${0.95 * fa})`); g.addColorStop(0.3, `rgba(142, 197, 244, ${0.6 * fa})`); g.addColorStop(1, 'rgba(142, 197, 244, 0)');
    c.fillStyle = g; c.beginPath(); c.arc(F.x, FY, Math.max(1, r), 0, 2 * Math.PI); c.fill();
  }
  const rp = prog(q, 0, 0.5);
  if (rp < 1) {
    c.strokeStyle = `rgba(142, 197, 244, ${0.7 * (1 - rp)})`;
    c.lineWidth = 16 * (1 - rp) + 0.5;
    c.beginPath(); c.arc(F.x, FY, 40 + 300 * ease.outCubic(rp), 0, 2 * Math.PI); c.stroke();
  }
  // Sparks streak out and shrink.
  const sp = ease.outCubic(prog(q, 0, 0.45));
  const len = 40 * (1 - prog(q, 0.08, 0.45));
  if (len > 0.5) {
    c.lineCap = 'round'; c.lineWidth = 7;
    for (const s of SPARKS) {
      const d0 = 70 + s.d * sp;
      c.strokeStyle = s.c;
      c.beginPath();
      c.moveTo(F.x + Math.cos(s.a) * d0, FY + Math.sin(s.a) * d0);
      c.lineTo(F.x + Math.cos(s.a) * (d0 + len), FY + Math.sin(s.a) * (d0 + len));
      c.stroke();
    }
  }
  // The pieces.
  for (const p of PIECES) {
    const alpha = 1 - prog(q, 0.12, 0.42);
    if (alpha <= 0) continue;
    const x = F.x + p.c[0] * scale + p.v[0] * q;
    const y = BASE_Y + p.c[1] * scale + p.v[1] * q + 0.5 * p.g * q * q;
    c.save();
    c.globalAlpha *= alpha;
    c.translate(x, y);
    c.rotate(p.w * q + (p.part === 'paper' ? 0.5 * Math.sin(9 * q + p.i) : 0));
    c.scale(scale * (1 - 0.45 * prog(q, 0, 0.42)), scale * (1 - 0.45 * prog(q, 0, 0.42)));
    c.translate(-p.c[0], -p.c[1]);
    if (p.part === 'back') drawBack(c);
    else if (p.part === 'front') drawFront(c);
    else drawPaper(c, PAPERS[p.i]);
    c.restore();
  }
}

// ------------------------------------------------------------------ the letters
// Out of the burst each letter springs from the folder to its place, turning and growing, on the springs of
// "Loop"'s letters, with a hop up out of the folder; at the start of the loop they leave as "Loop"'s do.
const TURN = [-200, 150, -130, 170, -230];
const ARC = [90, 150, 170, 150, 100];
const AWAY = [[-180, -700, -220], [-40, 720, 200], [30, -720, -190], [120, 700, 210], [240, -680, 230]];
function letterAt(u, i) {
  if (u < T_B) {
    const o = ease.inCubic(prog(u, T_EXIT + i * 0.035, T_EXIT + i * 0.035 + 0.3));
    if (o >= 1) return null;
    return { x: cx(i) + AWAY[i][0] * o, y: BASE_Y - mid + AWAY[i][1] * o, r: AWAY[i][2] * o, s: 1 };
  }
  const q = u - (T_B + 0.03 + i * 0.05);
  if (q < 0) return null;
  const p = spring(q, { k: 190, c: 14 });
  const pr = spring(q, { k: 160, c: 12 });
  const ps = spring(q, { k: 260, c: 16 });
  const pl = clamp(q / 0.42);
  const x0 = F.x - cx(i), y0 = FY - (BASE_Y - mid);
  return { x: cx(i) + x0 * (1 - p), y: BASE_Y - mid + y0 * (1 - p) - ARC[i] * 4 * pl * (1 - pl), r: TURN[i] * (1 - pr), s: 0.2 + 0.8 * ps };
}

// ------------------------------------------------------------------ the mascot
const S = 150;
const seat = () => [lx[0] + adv[0] * 0.21, BASE_Y - asc[0] - S * SIT + 4];
const MOUTH = [F.x + 6, BASE_Y - F.h * FRONT_H - 18];
const INSIDE = [F.x + 6, BASE_Y - F.h * 0.3]; // low enough that the front hides all of it
const LOOK0 = [1.6, 0.4]; // toward the word, where it rests and where the loop picks it up again
const GROUND = [300, BASE_Y - S * SIT];
function mascotRaw(t) {
  const u = wrap(t, LEN);
  const st = M({ s: S });
  st.look = [chain(u, LOOK0[0], [[T_HOP, -2], [T_DOWN + 0.04, 3], [T_LAND + 0.06, -3], [4.55, 2.6], [5.25, LOOK0[0]]], K.SPR.look),
    chain(u, LOOK0[1], [[T_HOP, 1.6], [T_DOWN + 0.04, 0.4], [T_LAND + 0.06, 1.2], [4.55, -1], [5.25, LOOK0[1]]], K.SPR.look)];
  st.blink = blink(u, [0.42, 1.2, 4.25, 5.5]);
  if (u < T_HOP) { [st.x, st.y] = seat(); return st; }
  if (u < T_DOWN) { st.happy = 1; return leap(st, u, T_HOP, T_DOWN, seat(), GROUND, 90, S, S); }
  if (u < T_J0) {
    // Lands, eyes the folder, and crouches to spring.
    [st.x, st.y] = GROUND;
    const crouch = Math.sin(0.5 * Math.PI * prog(u, T_J0 - 0.16, T_J0));
    st.sx *= 1 + 0.14 * crouch; st.sy *= 1 - 0.2 * crouch;
    return land(st, u, T_DOWN, 0.2);
  }
  if (u < T_J1) {
    leap(st, u, T_J0, T_J1, GROUND, MOUTH, 170, S, S * 0.84, 360);
    const stretch = 1 - prog(u, T_J0, T_J0 + 0.14);
    st.sy *= 1 + 0.16 * stretch; st.sx *= 1 - 0.1 * stretch;
    return st;
  }
  if (u < T_IN) {
    const p = ease.inQuad(prog(u, T_J1, T_IN));
    st.look = [-1, 3];
    [st.x, st.y] = [lerp(MOUTH[0], INSIDE[0], p), lerp(MOUTH[1], INSIDE[1], p)];
    st.s = S * 0.84;
    return st;
  }
  if (u < T_OUT) { st.o = 0; return st; }
  if (u < T_LAND) { st.happy = 1; return leap(st, u, T_OUT, T_LAND, [F.x, FY], seat(), 210, S * 0.6, S, 360); }
  [st.x, st.y] = seat();
  st.happy = u < T_LAND + 0.8 ? 1 : 0;
  return land(st, u, T_LAND, 0.2);
}
// live() breathes and sways at its own rates; here they are rounded to whole cycles of the loop, so it has no seam.
function mascotAt(u) {
  const st = live(mascotRaw, u, 0);
  const t0 = u + 23.04;
  const was = Math.sin(2 * Math.PI * 1.15 * t0);
  st.sy /= 1 + 0.022 * was; st.sx /= 1 - 0.014 * was;
  st.rot -= 2.2 * Math.sin(2 * Math.PI * 0.55 * t0 + 0.8);
  const br = Math.sin((2 * Math.PI * Math.round(1.15 * LEN) * u) / LEN);
  st.sy *= 1 + 0.022 * br; st.sx *= 1 - 0.014 * br;
  st.rot += 2.2 * Math.sin((2 * Math.PI * Math.round(0.55 * LEN) * u) / LEN + 0.8);
  return st;
}

// ------------------------------------------------------------------ a frame
function drawScene(c, u) {
  const f = folderAt(u);
  const m = mascotAt(u);
  const inside = u >= T_J0 && u < T_IN;
  // The mascot's shadow while it is on the ground or near it.
  if (u > T_HOP && u < T_J1) shadow(c, m.x, 0.3, clamp(1 - Math.max(0, GROUND[1] - m.y) / 160));
  if (f) {
    shadow(c, f.x, f.s * f.sx, clamp(f.s));
    inFolder(c, f, (k) => {
      drawBack(k);
      k.save(); k.translate(0, -f.lift); PAPERS.forEach((p) => drawPaper(k, p)); k.restore();
    });
    // The mascot goes in between the papers and the front, in the folder's place on the stage.
    if (inside) drawMascot(c, m);
    inFolder(c, f, (k) => drawFront(k, f.open));
  } else if (inside) drawMascot(c, m);
  drawBurst(c, u);
  c.font = FONT;
  c.textBaseline = 'alphabetic';
  c.textAlign = 'left';
  c.fillStyle = INK;
  [...WORD].forEach((ch, i) => {
    const l = letterAt(u, i);
    if (!l) return;
    c.save();
    c.translate(l.x, l.y);
    c.rotate((l.r * Math.PI) / 180);
    c.scale(l.s, l.s);
    c.fillText(ch, -(adv[i] - 0.01 * FS) / 2, mid);
    c.restore();
  });
  if (!inside) drawMascot(c, m);
}

const stageEl = $('stage');
stageEl.style.width = `${W}px`;
stageEl.style.height = `${H}px`;
const dpr = window.devicePixelRatio || 1;
const canvas = Object.assign(document.createElement('canvas'), { id: 'og', width: W * dpr, height: H * dpr });
stageEl.append(canvas);
const ctx = canvas.getContext('2d');
const acc = Object.assign(document.createElement('canvas'), { width: W * dpr, height: H * dpr });
const actx = acc.getContext('2d');
const one = Object.assign(document.createElement('canvas'), { width: W * dpr, height: H * dpr });
const octx = one.getContext('2d');

// The light theme's page: white, with the soft sky glow the site's heroes stand in.
function background(c) {
  c.fillStyle = '#ffffff';
  c.fillRect(0, 0, W, H);
  const g = c.createRadialGradient(W / 2, 300, 0, W / 2, 300, 560);
  g.addColorStop(0, 'rgba(142, 197, 244, .22)'); g.addColorStop(0.6, 'rgba(142, 197, 244, .07)'); g.addColorStop(1, 'rgba(142, 197, 244, 0)');
  c.fillStyle = g;
  c.fillRect(0, 0, W, H);
}
// While things move fast each frame averages six moments across half a frame, as the films' motion blur does.
const SUB = 6, STEP = 0.5 / FPS / (SUB - 1);
const fast = (u) => u > T_HOP - 0.02 && u < T_LAND + 0.6;
function render(ms) {
  const u = wrap(ms / 1000, LEN);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  background(ctx);
  if (!fast(u)) { drawScene(ctx, u); return; }
  actx.setTransform(1, 0, 0, 1, 0, 0);
  actx.clearRect(0, 0, acc.width, acc.height);
  actx.globalCompositeOperation = 'lighter';
  actx.globalAlpha = 1 / SUB;
  for (let k = 0; k < SUB; k++) {
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, one.width, one.height);
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawScene(octx, wrap(u - k * STEP, LEN));
    actx.drawImage(one, 0, 0);
  }
  actx.globalCompositeOperation = 'source-over';
  actx.globalAlpha = 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(acc, 0, 0);
}

await document.fonts.load(FONT);
measure();
const LEN_MS = LEN * 1000;
ready(render, { len: LEN_MS, fps: FPS, frames: Math.round(LEN * FPS), size: [W, H], poster: 5800,
  moments: { exit: T_EXIT * 1000, folder: T_FIN * 1000, leap: T_J0 * 1000, inside: T_IN * 1000, burst: T_B * 1000, landed: T_LAND * 1000 } });
