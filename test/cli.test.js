import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { createApplication } from '../src/server.js';
import { openBackend } from '../src/cli/backend.js';
import { RecordIdentity } from '../src/provenance/record-identity.js';
import { diskPaths, interpret } from '../src/cli/commands.js';
import { LineEditor } from '../src/cli/editor.js';
import { main } from '../src/cli/main.js';
import { mascotLines, wordmarkLines } from '../src/cli/pixels.js';
import { numbersIn } from '../src/cli/provenance.js';
import { runShell } from '../src/cli/shell.js';
import { createPainter, strip, truncate, width } from '../src/cli/style.js';
import { Screen } from './fixtures/screen.js';
import { removeAtExit } from './fixtures/cleanup.js';

// No Spotlight, quarantine marks or git: these tests read only Lasso's record.
const OFFLINE = Object.freeze({ platform: 'test', gitInstalled: false, run: () => null });

const me = { id: 'human:desktop', displayName: 'Desktop', actorType: 'HUMAN_SELF' };
const bo = { id: 'human:bo', displayName: 'Bo Lindqvist', actorType: 'HUMAN_COLLABORATOR' };
const chatgpt = { id: 'agent:chatgpt', displayName: 'ChatGPT', actorType: 'AI_AGENT' };

const income = (revenue, depreciation, supplies) => 'Account,Current Period,Prior Period\n'
  + `Revenue,${revenue},3980000\nDepreciation-Direct,${depreciation},590\nOffice Supplies,${supplies},310\nPayroll tax,225,210\n`;

const MEMO = '# Q3 board memo\n\nRevenue reached 4,200,000 this quarter.\n\n'
  + 'Depreciation held at 612, and office supplies came to 438.\n\nWe hired 14 people in 2025.\n';

/**
 * Two folders: Finance, whose income statement Bo edits after a copy of it
 * was mailed out, and Reports, whose notes ChatGPT edits. A memo outside
 * both quotes the statement's first numbers.
 */
function buildLibrary(t) {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-cli-test-'));
  removeAtExit(sandbox);
  const write = (relative, text) => {
    const file = path.join(sandbox, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  write('Finance/Q3/Income-Statement.csv', income(4200000, 612, 400));
  write('Reports/notes.md', '# Notes\n\nThe intro is long.\n\nKeep the appendix.\n');
  const dataDir = path.join(sandbox, 'library');
  const application = createApplication({ dataDir, watchProjects: false });
  const finance = application.timeline.importProject(path.join(sandbox, 'Finance'), me).project;
  const reports = application.timeline.importProject(path.join(sandbox, 'Reports'), me).project;
  application.dependencies.ensureIndex(finance.id);
  application.dependencies.ensureIndex(reports.id);
  const attachment = path.join(sandbox, 'Income-Statement (from email).csv');
  fs.copyFileSync(path.join(sandbox, 'Finance/Q3/Income-Statement.csv'), attachment);
  write('Finance/Q3/Income-Statement.csv', income(4215500, 684, 438));
  application.timeline.capture(finance.id, bo);
  application.dependencies.ensureIndex(finance.id);
  write('Reports/notes.md', '# Notes\n\nA shorter intro.\n\nKeep the appendix.\n');
  application.timeline.capture(reports.id, chatgpt, { source: 'AGENT_EDIT' });
  application.dependencies.ensureIndex(reports.id);
  const memo = write('memo.md', MEMO);
  return { sandbox, dataDir, attachment, memo, close: () => application.close() };
}

async function openLibrary(t) {
  const library = buildLibrary(t);
  await library.close();
  const backend = openBackend({ dataDir: library.dataDir, cwd: library.sandbox, readHistory: false, system: OFFLINE });
  t.after(() => backend.close());
  return { ...library, backend };
}

test('whence names the recorded version a copied file matches, and who replaced it', async (t) => {
  // Arrange
  const { backend, attachment } = await openLibrary(t);

  // Act
  const answer = await backend.call('whence', attachment);

  // Assert
  assert.equal(answer.matches.length, 1);
  const [match] = answer.matches;
  assert.equal(match.folder.name, 'Finance');
  assert.equal(match.path, 'Q3/Income-Statement.csv');
  assert.equal(match.version, 1);
  assert.equal(match.how, 'IMPORT');
  assert.equal(match.current, false);
  assert.equal(match.replaced.actor.name, 'Bo Lindqvist');
  assert.equal(match.replaced.version, 2);
});

test('whence says when no recorded version has a file\'s bytes, and lists files with its name', async (t) => {
  // Arrange
  const { backend, sandbox } = await openLibrary(t);
  const edited = path.join(sandbox, 'Downloads', 'Income-Statement.csv');
  fs.mkdirSync(path.dirname(edited), { recursive: true });
  fs.writeFileSync(edited, income(1, 2, 3));

  // Act
  const answer = await backend.call('whence', edited);

  // Assert
  assert.deepEqual(answer.matches, []);
  assert.deepEqual(answer.sameName.map((file) => `${file.folder}/${file.path}`), ['Finance/Q3/Income-Statement.csv']);
});

test('log lists who changed what, newest first, and narrows to AI agents', async (t) => {
  // Arrange
  const { backend } = await openLibrary(t);

  // Act
  const everything = await backend.call('log', {});
  const agents = await backend.call('log', { by: 'ai' });

  // Assert
  const edits = everything.entries.filter((entry) => entry.change === 'edited');
  assert.deepEqual(edits.map((entry) => entry.actor.name), ['ChatGPT', 'Bo Lindqvist']);
  assert.equal(edits[1].valueChanges.count, 3);
  assert.deepEqual(agents.entries.map((entry) => `${entry.folder}/${entry.path}`), ['Reports/notes.md']);
});

test('blame names who last set each cell of a file', async (t) => {
  // Arrange
  const { backend, dataDir } = await openLibrary(t);
  const person = new RecordIdentity({ dataDir }).settings().name;

  // Act
  const answer = await backend.call('blame', 'Income-Statement.csv');

  // Assert
  const byLabel = new Map(answer.rows.map((row) => [row.label, row]));
  assert.equal(byLabel.get('Depreciation-Direct · Current Period').actor.name, 'Bo Lindqvist');
  assert.equal(byLabel.get('Depreciation-Direct · Current Period').before, '612');
  assert.equal(byLabel.get('Payroll tax · Current Period').actor.name, person, 'the Mac app\'s edits are named by the person');
  assert.ok(answer.rows.every((row) => !/included rows/.test(row.label)), 'a table\'s row count is not a value anyone set');
});

test('diff shows the cells a save changed, and an earlier version when asked', async (t) => {
  // Arrange
  const { backend } = await openLibrary(t);

  // Act
  const latest = await backend.call('diff', 'Q3/Income-Statement.csv');
  const first = await backend.call('diff', 'Q3/Income-Statement.csv', { version: 'v1' });

  // Assert
  assert.equal(latest.chosen.actor.name, 'Bo Lindqvist');
  assert.deepEqual(latest.detail.table.cells.map((cell) => `${cell.row}: ${cell.before} → ${cell.after}`),
    ['Revenue: 4200000 → 4215500', 'Depreciation-Direct: 612 → 684', 'Office Supplies: 400 → 438']);
  assert.equal(first.chosen.version, 1);
  await assert.rejects(backend.call('diff', 'Q3/Income-Statement.csv', { version: 'v9' }), /did not change in version 9/);
});

test('verify finds which numbers in a document match, which are stale and which have no source', async (t) => {
  // Arrange
  const { backend, memo } = await openLibrary(t);

  // Act
  const answer = await backend.call('verify', memo);

  // Assert
  const byNumber = new Map(answer.results.map((result) => [result.number, result]));
  assert.equal(byNumber.get('4,200,000').status, 'stale');
  assert.equal(byNumber.get('4,200,000').source.currentValue, '4215500');
  assert.equal(byNumber.get('612').status, 'stale');
  assert.equal(byNumber.get('612').change.actor.name, 'Bo Lindqvist');
  assert.equal(byNumber.get('438').status, 'current');
  assert.equal(byNumber.get('14').status, 'unsourced');
  assert.equal(byNumber.has('2025'), false, 'a year names no value');
  assert.deepEqual(answer.tally, { current: 1, stale: 2, ambiguous: 0, unsourced: 1 });
});

test('watch reports each change recorded after its cursor, with the values it changed', async (t) => {
  // Arrange
  const { backend } = await openLibrary(t);

  // Act
  const { cursor, events } = await backend.call('events', 0);
  const later = await backend.call('events', cursor);

  // Assert
  const edit = events.find((event) => event.actor.name === 'Bo Lindqvist');
  assert.deepEqual(edit.files, [{ change: 'MODIFIED', path: 'Q3/Income-Statement.csv' }]);
  assert.ok(edit.values.some((value) => value.before === '612' && value.after === '684'));
  assert.equal(cursor, await backend.call('cursor'));
  assert.deepEqual(later.events, []);
});

test('a document\'s numbers leave out years, dates, list numbers and single digits', () => {
  // Arrange
  const text = '1. Revenue was 4,200 in 2024.\nOn Nov 21 we sold 7 units and 38.5% more.\nShipped on 2026-11-21, code Q3.';

  // Act
  const numbers = numbersIn(text).map((number) => number.raw);

  // Assert
  assert.deepEqual(numbers, ['4,200', '38.5%']);
});

test('one-shot lasso prints an answer, prints JSON when asked, and exits 1 when a number is stale', async (t) => {
  // Arrange
  const library = buildLibrary(t);
  await library.close();
  const run = async (...words) => {
    let text = '';
    const stdout = { columns: 100, isTTY: false, write: (chunk) => { text += chunk; return true; } };
    const code = await main(['--data-dir', library.dataDir, ...words], { stdout, stdin: { isTTY: false }, env: {} });
    return { code, text };
  };

  // Act
  const log = await run('log');
  const json = await run('--json', 'blame', 'Income-Statement.csv');
  const verified = await run('verify', library.memo);
  const unknown = await run('/frobnicate');

  // Assert
  assert.equal(log.code, 0);
  assert.match(log.text, /Bo Lindqvist edited Finance\/Q3\/Income-Statement\.csv/);
  assert.doesNotMatch(log.text, /\u001b\[/, 'piped output has no colour codes');
  assert.equal(JSON.parse(json.text).folder.name, 'Finance');
  assert.equal(verified.code, 1);
  assert.match(verified.text, /⚠ 2 stale/);
  assert.equal(unknown.code, 2);
  assert.match(unknown.text, /There is no \/frobnicate/);
});

test('words typed on the prompt get Lasso\'s suggestions in a peek panel, and Tab writes the chosen one', async (t) => {
  // Arrange
  const library = buildLibrary(t);
  await library.close();
  const screen = new Screen({ columns: 110 });
  const output = { columns: 110, isTTY: true, write: (chunk) => screen.write(chunk), on() {} };
  const input = new PassThrough();
  const shown = async (pattern, timeout = 20_000) => {
    const started = Date.now();
    while (!pattern.test(screen.text())) {
      if (Date.now() - started > timeout) assert.fail(`never showed ${pattern}:\n${screen.text()}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const type = async (keys) => {
    for (const key of keys) {
      input.write(key);
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  };
  const finished = runShell({ dataDir: library.dataDir, cwd: library.sandbox, paint: createPainter('truecolor'), version: '9.9.9',
    intro: false, input, output, historyFile: path.join(library.sandbox, 'history') });
  t.after(() => { input.write('\u0015'); input.write('\u0004'); });
  await shown(/for commands/);

  // Act
  await type([...'Revenue was']);
  await shown(/Suggestions \(\d+\)/);
  // The list is drawn first, and the source beside it once its preview is read.
  await shown(/Account\s+Current Period/);
  const panel = screen.lines();
  const first = panel.join('\n').match(/│  › (\d+)/)?.[1];
  await type(['\t']);
  await shown(new RegExp(`› Revenue was ${first}\\s`));
  await new Promise((resolve) => setTimeout(resolve, 400));
  const accepted = screen.text();
  await type(['\u0015', '\u0004']);
  const code = await finished;

  // Assert
  const rule = panel.findIndex((line) => /^─+▲─+$/.test(line));
  assert.ok(rule > 0, 'a rule in Lasso\'s blue opens the panel, pointing up at the typed words');
  assert.match(panel[rule + 1], /Income-Statement\.csv \/Finance\/Q3 – Suggestions \(\d+\)\s+esc ✕/);
  const body = panel.slice(rule + 2, rule + 8).join('\n');
  assert.match(body, /Account\s+Current Period/, 'the source\'s header row');
  assert.match(body, /Revenue\s+4215500\s+3980000/, 'the cited row of the table');
  assert.match(body, /│ ⌄ Income-Statement\.csv\s+\d/, 'the list groups suggestions by file, with a count');
  assert.ok(['4215500', '3980000'].includes(first), `the first suggestion is a revenue figure, not ${first}`);
  assert.match(accepted, new RegExp(`› Revenue was ${first} *│`), 'Tab writes the chosen figure once, after a space');
  assert.match(panel.join('\n'), /tab inserts · ↑↓ choose · esc closes/);
  assert.doesNotMatch(accepted, /Suggestions \(/, 'the panel closes once a suggestion is written');
  assert.equal(code, 0);
});

test('the peek panel stays out of a slash command being named', async (t) => {
  // Arrange
  const library = buildLibrary(t);
  await library.close();
  const screen = new Screen({ columns: 100 });
  const output = { columns: 100, isTTY: true, write: (chunk) => screen.write(chunk), on() {} };
  const input = new PassThrough();
  const finished = runShell({ dataDir: library.dataDir, cwd: library.sandbox, paint: createPainter('none'), version: '9.9.9',
    intro: false, input, output, historyFile: path.join(library.sandbox, 'history') });
  while (!screen.text().includes('for commands')) await new Promise((resolve) => setTimeout(resolve, 25));

  // Act
  for (const key of '/hist') { input.write(key); await new Promise((resolve) => setTimeout(resolve, 15)); }
  await new Promise((resolve) => setTimeout(resolve, 600));
  const shown = screen.text();
  input.write('\u0015');
  input.write('\u0004');
  await finished;

  // Assert
  assert.match(shown, /\/history/);
  assert.doesNotMatch(shown, /Suggestions \(/);
});

test('the shell opens with the mascot, runs a slash command, completes from the menu and leaves on Ctrl+D', async (t) => {
  // Arrange
  const library = buildLibrary(t);
  await library.close();
  const screen = new Screen({ columns: 100 });
  const output = { columns: 100, isTTY: true, write: (chunk) => screen.write(chunk), on() {} };
  const input = new PassThrough();
  const shown = async (text, timeout = 15_000) => {
    const started = Date.now();
    while (!screen.text().includes(text)) {
      if (Date.now() - started > timeout) assert.fail(`never showed ${text}:\n${screen.text()}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const type = async (keys) => {
    for (const key of keys) {
      input.write(key);
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  };

  // Act
  const finished = runShell({ dataDir: library.dataDir, cwd: library.sandbox, paint: createPainter('truecolor'), version: '9.9.9',
    intro: false, input, output, historyFile: path.join(library.sandbox, 'history') });
  await shown('for commands');
  const welcome = screen.text();
  await type(['/', 'b', 'l']);
  await shown('who wrote what in a file');
  await type(['\t', 'I', 'n', 'c']);
  await shown('Q3/Income-Statement.csv');
  await type(['\t', '\r']);
  await shown('was 612');
  await type(['\u0004']);
  const code = await finished;

  // Assert
  assert.match(welcome, /Welcome back/);
  assert.match(welcome, /▀█▄██████████▄█▀/, 'the mascot\'s hat brim');
  assert.doesNotMatch(welcome, /██▄▄▄▄▄▄  ██|▄▄▄▀ ▄▄▄▀/, 'no pixel-letter wordmark above the box');
  assert.match(welcome, /Recent activity/);
  assert.match(welcome, /ChatGPT edited notes\.md/);
  assert.match(screen.text(), /› \/blame Q3\/Income-Statement\.csv/);
  assert.match(screen.text(), /Happy trails/);
  assert.equal(code, 0);
  assert.deepEqual(fs.readFileSync(path.join(library.sandbox, 'history'), 'utf8').trim().split('\n'), ['/blame Q3/Income-Statement.csv']);
});

test('a file name holding a carriage return, like a folder\'s Icon file, is drawn visibly inside the prompt box', { skip: process.platform === 'win32' && 'Windows allows no such file name' }, async (t) => {
  // Arrange: macOS names a folder's custom icon file "Icon" and a carriage return.
  const library = buildLibrary(t);
  await library.close();
  fs.writeFileSync(path.join(library.sandbox, 'Icon\r'), '');
  const screen = new Screen({ columns: 100 });
  const output = { columns: 100, isTTY: true, write: (chunk) => screen.write(chunk), on() {} };
  const input = new PassThrough();
  const finished = runShell({ dataDir: library.dataDir, cwd: library.sandbox, paint: createPainter('truecolor'), version: '9.9.9',
    intro: false, input, output, historyFile: path.join(library.sandbox, 'history') });
  const shown = async (pattern) => {
    const started = Date.now();
    while (!pattern.test(screen.text())) {
      if (Date.now() - started > 15_000) assert.fail(`never showed ${pattern}:\n${screen.text()}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  await shown(/for commands/);

  // Act
  for (const key of [...'/whence Ico', '\t']) {
    input.write(key);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  await shown(/\/whence Icon␍/);
  const promptRow = screen.lines().find((line) => line.includes('/whence Icon'));
  input.write('\u0015');
  await new Promise((resolve) => setTimeout(resolve, 15));
  input.write('\u0004');
  await finished;

  // Assert
  assert.match(promptRow, /^│ › \/whence Icon␍ +│$/);
});

test('narrowing the window leaves one prompt box, with no old borders behind it', async (t) => {
  // Arrange
  const library = buildLibrary(t);
  await library.close();
  const screen = new Screen({ columns: 120 });
  const listeners = [];
  const output = { columns: 120, isTTY: true, write: (chunk) => screen.write(chunk), on: (name, listener) => { if (name === 'resize') listeners.push(listener); } };
  const input = new PassThrough();
  const finished = runShell({ dataDir: library.dataDir, cwd: library.sandbox, paint: createPainter('truecolor'), version: '9.9.9',
    intro: false, input, output, historyFile: path.join(library.sandbox, 'history') });
  const started = Date.now();
  while (!screen.text().includes('for commands')) {
    if (Date.now() - started > 15_000) assert.fail(`never showed the prompt:\n${screen.text()}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const welcomeBox = screen.lines().findIndex((line) => line.trimStart().startsWith('╭'));

  // Act
  for (const columns of [100, 80, 64]) {
    screen.resize(columns);
    output.columns = columns;
    for (const listener of listeners) listener();
  }
  const after = screen.lines().slice(welcomeBox + 1);
  input.write('\u0004');
  await finished;

  // Assert
  const tops = after.filter((line) => line.trimStart().startsWith('╭'));
  assert.equal(tops.length, 1, `one prompt box, not old borders too:\n${after.join('\n')}`);
});

for (const [gone, endTerminal] of [
  ['its input ends', (input) => input.end()],
  ['reading it fails', (input) => input.destroy(Object.assign(new Error('read EIO'), { code: 'EIO' }))],
]) {
  test(`the shell leaves when its terminal goes away (${gone}), as when the app holding it quits`, async (t) => {
    // Arrange
    const library = buildLibrary(t);
    await library.close();
    const screen = new Screen({ columns: 100 });
    let writesAfterEnd = 0;
    let ended = false;
    const output = { columns: 100, isTTY: true, write: (chunk) => { if (ended) writesAfterEnd += 1; else screen.write(chunk); }, on() {} };
    const input = new PassThrough();
    const finished = runShell({ dataDir: library.dataDir, cwd: library.sandbox, paint: createPainter('truecolor'), version: '9.9.9',
      intro: false, input, output, historyFile: path.join(library.sandbox, 'history') });
    const started = Date.now();
    while (!screen.text().includes('for commands')) {
      if (Date.now() - started > 15_000) assert.fail(`never showed the prompt:\n${screen.text()}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    // Act
    ended = true;
    endTerminal(input);
    const code = await Promise.race([finished, new Promise((resolve) => setTimeout(() => resolve('still running'), 5_000))]);

    // Assert
    assert.equal(code, 0);
    assert.equal(writesAfterEnd, 0, 'nothing is written to a terminal that is gone');
  });
}

test('the line editor moves and deletes by word and walks history, keeping the line being typed', () => {
  // Arrange
  const editor = new LineEditor({ history: ['log', 'blame model.csv'] });
  editor.insert('trace revenue');

  // Act and Assert
  editor.wordLeft();
  editor.insert('q3-');
  assert.equal(editor.text, 'trace q3-revenue');
  editor.end();
  editor.deleteWordBack();
  assert.equal(editor.text, 'trace ');
  editor.historyUp();
  assert.equal(editor.text, 'blame model.csv');
  editor.historyDown();
  assert.equal(editor.text, 'trace ');
  assert.equal(editor.commit(), 'trace ');
  assert.deepEqual(editor.history, ['log', 'blame model.csv', 'trace ']);
});

test('a typed line runs its command with or without a slash, a question asks, and other words search', () => {
  assert.equal(interpret('/blame model.csv').command.name, 'blame');
  assert.equal(interpret('blame model.csv').command.name, 'blame');
  assert.equal(interpret('which value is revenue?').command.name, 'ask');
  assert.equal(interpret('depreciation').command.name, 'find');
  assert.equal(interpret('/nope').unknown, 'nope');
});

test('the mascot and wordmark keep their shape without colour, and painted text measures as it shows', () => {
  // Arrange
  const plain = createPainter('none');
  const painted = createPainter('truecolor');

  // Act
  const mascot = mascotLines(plain);
  const word = wordmarkLines(plain);
  const green = painted.green('Revenue · Q3');

  // Assert
  assert.equal(mascot.length, 6);
  assert.match(mascot[3], /███ ██ ███/, 'the eyes are holes in the body');
  assert.equal(word[2], '█▄▄▄ █  █ ▄▄▄▀ ▄▄▄▀ ▀▄▄▀');
  assert.equal(width(green), 12);
  assert.equal(strip(truncate(green, 8)), 'Revenue…');
});

test('The terminal command starts as the Mac app carries it, with no pdf.js', (t) => {
  // Arrange: the app's copy of the server, whose node_modules hold only what build.sh bundles.
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-cli-bundle-'));
  removeAtExit(app);
  const root = path.resolve(import.meta.dirname, '..');
  for (const item of ['src', 'public', 'migrations', 'scripts', 'package.json']) fs.cpSync(path.join(root, item), path.join(app, item), { recursive: true });
  for (const dependency of ['web-ifc', 'polygon-clipping', 'robust-predicates', 'splaytree']) {
    fs.cpSync(path.join(root, 'node_modules', dependency), path.join(app, 'node_modules', dependency), { recursive: true });
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-cli-home-'));
  removeAtExit(home);
  const env = { ...process.env, HOME: home };
  delete env.LASSO_DATA_DIR;
  const run = (...words) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(app, 'src/cli/main.js'),
    '--no-color', ...words], { encoding: 'utf8', env, cwd: home });

  // Act
  const version = run('--version');
  const whence = run('whence', path.join(app, 'package.json'));

  // Assert
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout, /^lasso \d+\.\d+\.\d+/);
  assert.equal(whence.status, 0, whence.stderr);
  assert.match(whence.stdout, /package\.json\s+read on the spot/, 'with no library there, the file is read where it is');
});

test('Completing a path keeps the folder typed before it, with the slashes this computer writes', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-cli-paths-'));
  removeAtExit(folder);
  fs.mkdirSync(path.join(folder, 'Client files'));
  fs.writeFileSync(path.join(folder, 'client.csv'), 'a\n');

  const values = diskPaths(path.join(folder, 'cl')).map((entry) => entry.value);
  const inside = diskPaths(`${folder}${path.sep}`).map((entry) => entry.value);

  assert.deepEqual(values, [path.join(folder, `Client files${path.sep}`), path.join(folder, 'client.csv')]);
  assert.deepEqual(inside, values);
});
