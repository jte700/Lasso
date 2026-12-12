// Renders the recordings (film.html?film=<name>) frame by frame in headless Chrome (CDP) and encodes them with ffmpeg.
//   node render.mjs video <film> [light|dark]              -> ../../assets/media/<film>-<theme>.mp4 and .webp poster (both themes by default)
//   node render.mjs poster <film> [light|dark]             -> only the posters
//   node render.mjs stills <film> <dir> <ms,ms,...> [light|dark]   -> PNG frames to look at
//   node render.mjs og                                     -> ../../og/preview.mp4 and preview.png, the link preview (films/og.js)
//   node render.mjs letters                                -> ../../assets/img/email/lasso-letters.gif and -dark.gif, and their
//                                                             stills, the waitlist email's logo (films/lasso-letters.js)
// Serves website/ itself, Outlook's own Aptos from the Outlook app at /outlook-fonts/, ChatGPT's and Claude's logos from
// their apps at /app-glyphs/ (never copied) and The Loop's Figtree from desktop/Fonts at /figtree.ttf.
// Needs Google Chrome, ffmpeg, Microsoft Outlook, ChatGPT and Claude.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, rmSync, renameSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname, normalize, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FONTS = '/Applications/Microsoft Outlook.app/Contents/Resources/DFonts/';
// The writers' logos, read from their apps as Lasso's WriterLogo reads them, never copied into the site.
const GLYPHS = { '/app-glyphs/chatgpt.png': '/Applications/ChatGPT.app/Contents/Resources/chatgptTemplate@2x.png',
  '/app-glyphs/claude.png': '/Applications/Claude.app/Contents/Resources/TrayIconTemplate@2x.png' };
// The Loop's typeface, from the Mac app's own copy (desktop/Fonts, OFL).
const FIGTREE = fileURLToPath(new URL('../../../desktop/Fonts/Figtree-VariableFont_wght.ttf', import.meta.url));
const MEDIA = join(ROOT, 'assets/media');
const TYPES = { '.webp': 'image/webp', '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf' };

function serve() {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(req.url.split('?')[0]);
    if (GLYPHS[path]) return res.writeHead(200, { 'content-type': 'image/png' }).end(readFileSync(GLYPHS[path]));
    if (path === '/figtree.ttf') return res.writeHead(200, { 'content-type': 'font/ttf' }).end(readFileSync(FIGTREE));
    const [base, rel] = path.startsWith('/outlook-fonts/') ? [FONTS, path.slice('/outlook-fonts/'.length)] : [ROOT, path];
    const file = normalize(join(base, rel));
    if (!file.startsWith(base)) return res.writeHead(403).end();
    try { if (!statSync(file).isFile()) throw new Error('not a file'); } catch { return res.writeHead(404).end(); }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function launch() {
  const profile = mkdtempSync(join(tmpdir(), 'lasso-rec-'));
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

async function openFilm(cdp, base, film, theme) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => cdp.send(method, params, sessionId);
  const evaluate = async (expression) => (await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;
  await call('Page.enable');
  const load = async (w, h) => {
    await call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: false });
    await call('Page.navigate', { url: `${base}/media-src/recordings/film.html?film=${film}&theme=${theme}` });
    for (let i = 0; i < 400 && !(await evaluate('window.ready === true')); i++) await new Promise((r) => setTimeout(r, 50));
    if (!(await evaluate('window.ready === true'))) throw new Error(`${film} never became ready`);
  };
  // First learn the film's size, then open it again at that size so nothing is cut or scaled.
  await load(1000, 1000);
  const info = await evaluate('window.sceneInfo');
  await load(info.size[0], info.size[1]);
  const paint = (t) => evaluate(`render(${t}), new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  const shot = async (format = 'png', quality) => Buffer.from((await call('Page.captureScreenshot', { format, quality, optimizeForSpeed: format === 'png' })).data, 'base64');
  return { info, paint, shot, close: () => cdp.send('Target.closeTarget', { targetId }) };
}

async function poster(page, film, theme) {
  await page.paint(page.info.poster ?? 0);
  writeFileSync(join(MEDIA, `${film}-${theme}.webp`), await page.shot('webp', 88));
}

// The link preview is drawn at twice its size like the films and scaled down to the 1200 by 630 that link cards ask for,
// small enough for Messages to fetch at once.
async function og(cdp, base) {
  const page = await openFilm(cdp, base, 'og', 'light');
  const [w, h] = page.info.size;
  const dir = join(ROOT, 'og');
  await page.paint(page.info.poster ?? 0);
  writeFileSync(join(dir, 'preview.png'), await page.shot('png'));
  const out = await video(page, join(dir, 'preview.mp4'), { scale: `${w}:${h}`, crf: process.env.CRF || '24' });
  // The poster is taken at the page's two pixels a point; bring it to the size the tags give.
  await new Promise((resolve, reject) => spawn('sips', ['-z', String(h), String(w), join(dir, 'preview.png')], { stdio: 'ignore' })
    .on('exit', (code) => (code ? reject(new Error(`sips ${code}`)) : resolve())));
  return out;
}

// An email runs no script and few mail apps play video, so its moving logo is a GIF, nearly twice the size it is shown
// at and few enough colours that a phone fetches it at once. The stills are its first frame, the finished logo, for
// anyone who asks for less motion.
async function letters(cdp, base, theme) {
  const page = await openFilm(cdp, base, 'lasso-letters', theme);
  const { info } = page;
  const name = join(ROOT, 'assets/img/email', `lasso-letters${theme === 'dark' ? '-dark' : ''}`);
  const size = 'scale=800:-1:flags=lanczos';
  const encode = (args, out) => {
    const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(info.fps), '-c:v', 'png', '-i', '-', ...args, out], { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = new Promise((resolve, reject) => ffmpeg.on('exit', (code) => (code ? reject(new Error(`ffmpeg ${code}`)) : resolve())));
    return { stdin: ffmpeg.stdin, done };
  };
  const gif = encode(['-filter_complex', `${size},split[a][b];[a]palettegen=max_colors=${process.env.COLORS || 64}:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`, '-loop', '0'], `${name}.gif`);
  for (let i = 0; i < info.frames; i++) {
    await page.paint((i * 1000) / info.fps);
    const png = await page.shot('png');
    if (i === 0) { const still = encode(['-vf', size, '-frames:v', '1'], `${name}.png`); still.stdin.end(png); await still.done; }
    if (!gif.stdin.write(png)) await new Promise((r) => gif.stdin.once('drain', r));
  }
  gif.stdin.end();
  await gif.done;
  await page.close();
  return `${name}.gif`;
}

async function film(cdp, base, name, theme) {
  const page = await openFilm(cdp, base, name, theme);
  await poster(page, name, theme);
  return video(page, join(MEDIA, `${name}-${theme}.mp4`));
}

async function video(page, out, { scale, crf = process.env.CRF || '21' } = {}) {
  const { info } = page;
  // The film is written beside its old copy and only takes its name once whole, so a page open
  // while it renders keeps playing the old one instead of a file with no index yet.
  const part = join(dirname(out), `.${basename(out, '.mp4')}.part.mp4`);
  const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(info.fps), '-c:v', 'png', '-i', '-',
    ...(scale ? ['-vf', `scale=${scale}:flags=lanczos`] : []),
    '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-preset', 'slow', '-crf', crf,
    '-g', String(info.fps * 2), '-movflags', '+faststart', '-an', part], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((resolve, reject) => ffmpeg.on('exit', (code) => (code ? reject(new Error(`ffmpeg ${code}`)) : resolve())))
    .then(() => renameSync(part, out), (err) => { rmSync(part, { force: true }); throw err; });
  for (let i = 0; i < info.frames; i++) {
    await page.paint((i * 1000) / info.fps);
    const png = await page.shot('png');
    if (!ffmpeg.stdin.write(png)) await new Promise((r) => ffmpeg.stdin.once('drain', r));
    if (i % 120 === 0) process.stdout.write(`  ${basename(out)} frame ${i}/${info.frames}\n`);
  }
  ffmpeg.stdin.end();
  await done;
  await page.close();
  return out;
}

const [mode, name, ...rest] = process.argv.slice(2);
const server = await serve();
const base = `http://127.0.0.1:${server.address().port}`;
const { chrome, ws, profile } = await launch();
const cdp = await connect(ws);
try {
  if (mode === 'stills') {
    const [dir, list, theme = 'light'] = rest;
    const page = await openFilm(cdp, base, name, theme);
    console.log(JSON.stringify({ len: page.info.len, moments: page.info.moments }));
    mkdirSync(dir, { recursive: true });
    for (const t of list.split(',').map(Number)) {
      await page.paint(t);
      writeFileSync(join(dir, `${name}-${theme}-${String(Math.round(t)).padStart(5, '0')}.png`), await page.shot('png'));
    }
    await page.close();
  } else if (mode === 'og') {
    const started = Date.now();
    console.log(`${await og(cdp, base)} in ${((Date.now() - started) / 1000).toFixed(0)}s`);
  } else if (mode === 'letters') {
    for (const theme of ['light', 'dark']) {
      const out = await letters(cdp, base, theme);
      console.log(`${out} ${(statSync(out).size / 1024).toFixed(0)} KB`);
    }
  } else if (mode === 'video' || mode === 'poster') {
    for (const theme of rest.length ? rest : ['light', 'dark']) {
      const started = Date.now();
      if (mode === 'poster') { const page = await openFilm(cdp, base, name, theme); await poster(page, name, theme); await page.close(); continue; }
      const out = await film(cdp, base, name, theme);
      console.log(`${out} in ${((Date.now() - started) / 1000).toFixed(0)}s`);
    }
  } else console.log('usage: node render.mjs video|poster <film> [light|dark] | stills <film> <dir> <ms,...> [light|dark] | og | letters');
} finally {
  cdp.close();
  server.close();
  const exited = new Promise((r) => chrome.once('exit', r));
  chrome.kill();
  await exited;
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
