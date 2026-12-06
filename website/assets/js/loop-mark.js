/* Loop's logo at the top of its page: "Loop" builds out of tumbling letters while three mascots
   leap in and hop to their seats. A port of the closing logo of Loop's launch film
   (trailer/bento/loop.js, the source of loop-launch-text-animation.mp4): the same springs, hops
   and follow-through, in the film's 960 by 540 stage units, drawn on motion.js's stage (a canvas
   over the whole hero with the film's motion blur). Afterwards the mascots breathe, blink, look
   about and now and then hop. Pressing the logo sends everything off and builds it again. With
   reduced motion the finished logo is drawn once. Styles in hero-quirks.css. */
(() => {
  'use strict';

  const mark = document.querySelector('[data-loop-mark]');
  const K = window.LassoMotion;
  if (!mark || !K) return;
  const { prog, ease, spring, look2, blink, M, leap, land, idle, live, drawMascot, mascotBounds } = K;

  // ------------------------------------------------------------------ the word, in stage units
  const WORD = 'Loop';
  const FS = 190;
  const FONT = `800 ${FS}px Figtree, system-ui, sans-serif`;
  const TRACK = -6;
  const BASE_Y = 326; // the logo's baseline
  let adv = [];
  let asc = [];
  let lx = [];
  let mid = 0; // the baseline's distance below the middle of a letter's line box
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
  const top = (i) => BASE_Y - asc[i]; // a letter's ink top
  const cx = (i) => lx[i] + adv[i] / 2;

  // Each letter comes from its own side, turning; on a replay it goes off another way.
  const FROM = [[-560, -260, -150], [-90, 430, 170], [110, -440, -160], [600, 180, 140]];
  const AWAY = [[-160, -680, -220], [40, 700, 200], [-30, -700, -190], [220, 680, 230]];
  function letter(u, i, out) {
    const q = u - (0.02 + i * 0.075);
    if (q < 0) return null;
    const p = spring(q, { k: 190, c: 14 });
    const pr = spring(q, { k: 160, c: 12 });
    const ps = spring(q, { k: 260, c: 16 });
    let dx = FROM[i][0] * (1 - p);
    let dy = FROM[i][1] * (1 - p);
    let r = FROM[i][2] * (1 - pr);
    if (out != null) {
      const o = ease.inCubic(prog(u, out + i * 0.035, out + i * 0.035 + 0.3));
      if (o >= 1) return null;
      dx += AWAY[i][0] * o; dy += AWAY[i][1] * o; r += AWAY[i][2] * o;
    }
    return { x: cx(i) + dx, y: BASE_Y - mid + dy, r, s: 0.5 + 0.5 * ps };
  }

  // ------------------------------------------------------------------ the three mascots
  const PINK = '#ff9cc6';
  const LEMON = '#ffd45e';
  const { SIT } = K;
  const HS = 120;
  const PS = 98;
  const LS = 90;
  // Seats on the logo: on the first o, then the p; in front of the L's foot, then on its top;
  // beside the p, then in front of the second o.
  const seatO1 = (s) => [cx(1), top(1) - s * SIT + 4];
  const seatP = (s) => [cx(3) + 8, top(3) - s * SIT + 4];
  const seatL = (s) => [lx[0] + adv[0] * 0.2, top(0) - s * SIT + 4];
  const besideL = (s) => [lx[0] + adv[0] * 0.66, BASE_Y - s * 0.52];
  const inO2 = (s) => [cx(2) + 4, BASE_Y - s * 0.46];
  const besideP = (s) => [lx[3] + adv[3] + s * 0.3, BASE_Y - s * SIT];

  // The film's closing logo, timed from when its letters begin (u = 0): all three leap in at
  // 0.2 s, land beside the letters, and hop to their seats about half a second later.
  function logoHero(t, t0) {
    const st = M({ s: HS });
    st.blink = blink(t, [t0 + 1.2, t0 + 2.4]);
    if (t < t0 + 0.08) { st.o = 0; return st; }
    if (t < t0 + 0.48) return leap(st, t, t0 + 0.08, t0 + 0.48, [1060, -110], seatO1(HS), 30, HS, HS, -360);
    if (t < t0 + 0.92) { [st.x, st.y] = seatO1(HS); return land(st, t, t0 + 0.48); }
    if (t < t0 + 1.2) return leap(st, t, t0 + 0.92, t0 + 1.2, seatO1(HS), seatP(HS), 80, HS, HS);
    [st.x, st.y] = seatP(HS);
    return land(st, t, t0 + 1.2);
  }
  function logoPink(t, t0) {
    const st = M({ s: PS, color: PINK });
    st.blink = blink(t, [t0 + 1.5]);
    if (t < t0 + 0.18) { st.o = 0; return st; }
    if (t < t0 + 0.56) return leap(st, t, t0 + 0.18, t0 + 0.56, [-100, 640], besideL(PS), 170, PS, PS, 360);
    if (t < t0 + 1.02) { [st.x, st.y] = besideL(PS); return land(st, t, t0 + 0.56); }
    if (t < t0 + 1.3) return leap(st, t, t0 + 1.02, t0 + 1.3, besideL(PS), seatL(PS), 70, PS, PS);
    [st.x, st.y] = seatL(PS);
    return land(st, t, t0 + 1.3);
  }
  function logoLemon(t, t0) {
    const st = M({ s: LS, color: LEMON });
    st.blink = blink(t, [t0 + 1.8]);
    if (t < t0 + 0.26) { st.o = 0; return st; }
    if (t < t0 + 0.62) return leap(st, t, t0 + 0.26, t0 + 0.62, [1080, 480], besideP(LS), 150, LS, LS, -360);
    if (t < t0 + 1.06) { [st.x, st.y] = besideP(LS); return land(st, t, t0 + 0.62); }
    if (t < t0 + 1.34) return leap(st, t, t0 + 1.06, t0 + 1.34, besideP(LS), inO2(LS), 80, LS, LS);
    [st.x, st.y] = inO2(LS);
    return land(st, t, t0 + 1.34);
  }

  // Once the film's ending has played out (3.2 s), each mascot keeps living on its own rhythm.
  const IDLE = 3.2;
  const LIFE = [
    { hop: 5.2, blink: [4.1, 0.6], look: [3.3, 0.9], last: [0, 0] },
    { hop: 2.0, blink: [5.3, 1.9], look: [4.4, 0.2], last: [2, -1] },
    { hop: 7.6, blink: [4.7, 3.1], look: [3.9, 1.5], last: [-2, 1] },
  ];
  function heroIn(u) {
    const st = logoHero(u, 0.12);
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
    const st = logoPink(u, 0.02);
    st.look = look2(u, [[1.04, [3, 0]], [2.04, [2, -1]]]);
    return idle(st, u - IDLE, 1, LIFE[1]);
  }
  function lemonIn(u) {
    const st = logoLemon(u, -0.06);
    st.look = look2(u, [[1.24, [-3, 0]], [2.24, [-2, 1]]]);
    return idle(st, u - IDLE, 2, LIFE[2]);
  }
  // On a replay each one leaps off the way the film sends it, from wherever it was.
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

  // ------------------------------------------------------------------ the scene
  let ink = '#1b1f17';
  const PHASE = [0, 1.7, 3.1];
  function scene(T, at) {
    const raw = (j) => (t) => { const b = at(t); return b ? mascotIn(j, b.u, b.out) : M({ o: 0 }); };
    const b = at(T);
    const letters = [...WORD].map((_, i) => (b ? letter(b.u, i, b.out) : null));
    const mascots = [0, 1, 2].map((j) => live(raw(j), T, PHASE[j]));
    return {
      bounds(add) {
        letters.forEach((l) => l && add(l.x, l.y, 0.72 * FS * l.s));
        mascots.forEach((m) => mascotBounds(m, add));
      },
      draw(ctx) {
        ctx.font = FONT;
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';
        ctx.fillStyle = ink;
        letters.forEach((l, i) => {
          if (!l) return;
          ctx.save();
          ctx.translate(l.x, l.y);
          ctx.rotate((l.r * Math.PI) / 180);
          ctx.scale(l.s, l.s);
          ctx.fillText(WORD[i], -(adv[i] - 0.01 * FS) / 2, mid);
          ctx.restore();
        });
        mascots.forEach((m) => drawMascot(ctx, m));
      },
    };
  }

  K.stage({
    mark,
    // The part of the stage the logo box on the page stands for: the letters and the mascots on
    // them. The canvas reaches past it to the hero's edges.
    box: { x: 240, y: 112, w: 480, h: 272 },
    fonts: [`800 ${FS}px Figtree`],
    fast: (u) => u < 3.05,
    rest: 3.4,
    prepare: measure,
    theme: (css) => { ink = css.color || ink; },
    scene,
  });
})();
