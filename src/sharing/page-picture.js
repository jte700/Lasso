// A document's page as a picture, for clients with no PDF view of their own.
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderCache } from './swift-helper.js';

const program = fileURLToPath(new URL('./portable/render-page-picture.js', import.meta.url));
const cached = renderCache({ entries: 48, bytes: 64 * 1024 * 1024 });
const TIMEOUT_MS = 45_000;
const MAX_ANSWER_BYTES = 40 * 1024 * 1024;

/**
 * Page `page` of a PDF as a JPEG in base64, with `text` and its `words` tinted
 * in `accent`; with `layout`, also every word's place and every page's size.
 * @param {Buffer} content the PDF
 * @param {{page: number, width: number, accent: string, text?: string, words?: string[], layout?: boolean}} request
 * @returns {Promise<Buffer>} the answer as JSON
 */
export function pagePicture(content, request) {
  const asked = JSON.stringify(request);
  return cached(crypto.createHash('sha256').update(content).update(asked).digest('hex'), () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--max-old-space-size=384', program, asked], { windowsHide: true, timeout: TIMEOUT_MS });
    const answer = [];
    let bytes = 0, problem = '';
    child.stdout.on('data', (chunk) => { bytes += chunk.length; if (bytes > MAX_ANSWER_BYTES) child.kill(); else answer.push(chunk); });
    child.stderr.on('data', (chunk) => { problem = (problem + chunk).slice(-500); });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 && bytes <= MAX_ANSWER_BYTES ? resolve(Buffer.concat(answer)) : reject(new Error(problem.trim() || 'The page could not be drawn.'))));
    // It may end before it has read everything, which its exit code reports.
    child.stdin.on('error', () => {});
    child.stdin.end(content);
  }));
}
