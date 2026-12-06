// Renders film.html frame by frame in headless Chrome (CDP) and encodes it with ffmpeg.
//   node render.mjs video [light|dark]          -> ../../assets/media/hero-<theme>.mp4 and .webp poster (both themes by default)
//   node render.mjs poster [light|dark]         -> only the posters
//   node render.mjs stills <dir> <ms,ms,...> [light|dark]   -> PNG frames to check
// Serves this folder itself, so nothing else needs to run. Needs Google Chrome and ffmpeg.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HERE = fileURLToPath(new URL('.', import.meta.url));
const MEDIA = fileURLToPath(new URL('../../assets/media/', import.meta.url));
const TYPES = { '.webp': 'image/webp', '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };

function serve() {
  const server = createServer((req, res) => {
    const root = normalize(join(HERE, '../..'));
    const file = normalize(join(root, decodeURIComponent(req.url.split('?')[0])));
    if (!file.startsWith(root)) return res.writeHead(403).end();
    try { statSync(file); } catch { return res.writeHead(404).end(); }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function launch() {
  const profile = mkdtempSync(join(tmpdir(), 'lasso-hero-'));
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--hide-scrollbars', '--mute-audio', '--force-color-profile=srgb', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  return new Promise((resolve, reject) => {
    let log = '';
    chrome.stderr.on('data', (d) => {
      log += d;
      const m = log.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) resolve({ chrome, ws: m[1], profile });
    });
    chrome.on('exit', (code) => reject(new Error(`Chrome exited (${code}): ${log.slice(-400)}`)));
  });
}

function connect(url) {
  const socket = new WebSocket(url);
  let next = 1;
  const pending = new Map();
  socket.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    const wait = msg.id && pending.get(msg.id);
    if (!wait) return;
    pending.delete(msg.id);
    if (msg.error) wait.reject(new Error(`${wait.method}: ${msg.error.message}`)); else wait.resolve(msg.result);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = next++;
    pending.set(id, { resolve, reject, method });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  return new Promise((resolve) => { socket.onopen = () => resolve({ send, close: () => socket.close() }); });
}

async function openFilm(cdp, base, theme, query = '') {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => cdp.send(method, params, sessionId);
  await call('Page.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1000, height: 625, deviceScaleFactor: 2, mobile: false });
  await call('Page.navigate', { url: `${base}/media-src/hero-film/film.html?theme=${theme}${query}` });
  const evaluate = async (expression) => (await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;
  for (let i = 0; i < 400 && !(await evaluate('window.ready === true')); i++) await new Promise((r) => setTimeout(r, 50));
  if (!(await evaluate('window.ready === true'))) throw new Error('film.html never became ready');
  const paint = (t) => evaluate(`render(${t}), new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  const shot = async (format = 'png', quality) => Buffer.from((await call('Page.captureScreenshot', { format, quality, optimizeForSpeed: format === 'png' })).data, 'base64');
  return { evaluate, paint, shot, close: () => cdp.send('Target.closeTarget', { targetId }) };
}

// The poster is the card's first offer, before any key is pressed: what a still page shows.
async function poster(page, info, theme) {
  await page.paint(info.moments.firstCard + 700);
  writeFileSync(join(MEDIA, `hero-${theme}.webp`), await page.shot('webp', 88));
}

async function video(cdp, base, theme) {
  const page = await openFilm(cdp, base, theme);
  const info = await page.evaluate('window.sceneInfo');
  await poster(page, info, theme);
  const out = join(MEDIA, `hero-${theme}.mp4`);
  const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(info.fps), '-c:v', 'png', '-i', '-',
    '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-preset', 'slow', '-crf', process.env.CRF || '20', '-tune', 'animation',
    '-g', String(info.fps * 2), '-movflags', '+faststart', '-an', out], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((resolve, reject) => ffmpeg.on('exit', (code) => (code ? reject(new Error(`ffmpeg ${code}`)) : resolve())));
  for (let i = 0; i < info.frames; i++) {
    await page.paint((i * 1000) / info.fps);
    const png = await page.shot('png');
    if (!ffmpeg.stdin.write(png)) await new Promise((r) => ffmpeg.stdin.once('drain', r));
    if (i % 120 === 0) process.stdout.write(`  ${theme} frame ${i}/${info.frames}\n`);
  }
  ffmpeg.stdin.end();
  await done;
  await page.close();
  return out;
}

async function stills(cdp, base, theme, dir, times) {
  const page = await openFilm(cdp, base, theme);
  const info = await page.evaluate('window.sceneInfo');
  console.log(JSON.stringify(info));
  mkdirSync(dir, { recursive: true });
  for (const t of times) {
    await page.paint(t);
    writeFileSync(join(dir, `${theme}-${String(Math.round(t)).padStart(5, '0')}.png`), await page.shot('png'));
  }
  await page.close();
}

const [mode, ...rest] = process.argv.slice(2);
const server = await serve();
const base = `http://127.0.0.1:${server.address().port}`;
const { chrome, ws, profile } = await launch();
const cdp = await connect(ws);
try {
  if (mode === 'stills') {
    const [dir, list, theme = 'light'] = rest;
    await stills(cdp, base, theme, dir, list.split(',').map(Number));
  } else if (mode === 'video') {
    for (const theme of rest.length ? rest : ['light', 'dark']) {
      const started = Date.now();
      const out = await video(cdp, base, theme);
      console.log(`${out} in ${((Date.now() - started) / 1000).toFixed(0)}s`);
    }
  } else if (mode === 'poster') {
    for (const theme of rest.length ? rest : ['light', 'dark']) {
      const page = await openFilm(cdp, base, theme);
      await poster(page, await page.evaluate('window.sceneInfo'), theme);
      await page.close();
    }
  } else if (mode === 'calib') {
    const [dir, theme = 'light'] = rest;
    mkdirSync(dir, { recursive: true });
    for (const which of ['1', 'ref']) {
      const page = await openFilm(cdp, base, theme, `&calib=${which}`);
      await page.paint(0);
      await new Promise((r) => setTimeout(r, 300));
      await page.paint(0);
      writeFileSync(join(dir, `calib-${theme}-${which}.png`), await page.shot('png'));
      await page.close();
    }
  } else console.log('usage: node render.mjs video [light|dark] | stills <dir> <ms,ms,...> [light|dark]');
} finally {
  cdp.close();
  server.close();
  const exited = new Promise((r) => chrome.once('exit', r));
  chrome.kill();
  await exited;
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
