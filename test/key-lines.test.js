import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';
import { keyLines, keyLinesInFile } from '../src/sharing/key-lines.js';

const actor = { id: 'human:key-lines', displayName: 'Key lines test', actorType: 'HUMAN_SELF' };
const kinds = (text) => keyLines(text).map(({ line, kind }) => [line, kind]);

test('keys in their published formats are found on their lines', () => {
  // Arrange
  const text = [
    'import boto3',
    'AWS_ACCESS_KEY_ID = "AKIAIOSFODNN7EXAMPLE"',
    'client = OpenAI(api_key="sk-proj-4fJk2LmQ9xT7vB1nR8sW3yZ6aD0cE5gH")',
    'headers = {"Authorization": "Bearer ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}',
    'stripe.api_key = "sk_live_51HxYzAbCdEfGhIjKlMnOp"',
    '-----BEGIN RSA PRIVATE KEY-----',
    'DATABASE_URL = "postgres://admin:Tr0ub4dor3@db.internal:5432/app"',
  ].join('\n');

  // Act
  const found = kinds(text);

  // Assert
  assert.deepEqual(found, [[2, 'access key'], [3, 'API key'], [4, 'token'], [5, 'API key'], [6, 'private key'], [7, 'password']]);
});

test('a password, token or secret written out in an assignment is found', () => {
  // Arrange
  const text = [
    'password = "hunter2hunter2"',
    "admin_password: 'correcthorsebattery'",
    'export const sessionSecret = \'9f8e7d6c5b4a3210\';',
    'api_token: a8F3kL9qP2xZ7mN4',
    'DB_PASSWORD=Sup3rS3cret!',
  ].join('\n');

  // Act
  const found = kinds(text);

  // Assert
  assert.deepEqual(found, [[1, 'password'], [2, 'password'], [3, 'secret'], [4, 'token'], [5, 'password']]);
});

test('placeholders, environment lookups and ordinary code are not keys', () => {
  // Arrange
  const text = [
    'password = os.environ["DB_PASSWORD"]',
    'const token = process.env.GITHUB_TOKEN;',
    'api_key = "<your-api-key>"',
    'secret: ${SECRET}',
    'password = "changeme"',
    'token = getToken(request)',
    'const secretKey = config.secret;',
    'def check_password(password: str) -> bool:',
    'PASSWORD_MIN_LENGTH = 12',
    'token_url = "https://auth.example.com/oauth/token"',
    '# Set the API key in your environment before running.',
    'password = ""',
    'auth_header = "Authorization"',
    "tokenUnit: 'caller_supplied_tokenizer',",
    'secret_name = "stripe-production"',
  ].join('\n');

  // Act
  const found = keyLines(text);

  // Assert
  assert.deepEqual(found, []);
});

test('only text files are read for keys', () => {
  // Arrange
  const content = Buffer.from('API_KEY="sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWx"\n');

  // Act
  const inCode = keyLinesInFile('src/settings.py', content);
  const inPicture = keyLinesInFile('photo.png', content);

  // Assert
  assert.deepEqual(inCode, [{ line: 1, kind: 'API key' }]);
  assert.deepEqual(inPicture, []);
});

test('the share target and the share editor say which lines look like keys', async (t) => {
  // Arrange
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-key-lines-'));
  const root = path.join(sandbox, 'Service');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'settings.py'), 'DEBUG = False\nSTRIPE_KEY = "sk_live_51HxYzAbCdEfGhIjKlMnOp"\n');
  fs.writeFileSync(path.join(root, 'app.py'), 'def main():\n    return 1\n');
  const app = createApplication({ dataDir: path.join(sandbox, 'history'), watchProjects: false, port: 0 });
  t.after(async () => { await app.close(); fs.rmSync(sandbox, { recursive: true, force: true }); });
  await app.workspace.add([fs.realpathSync(root)], actor);
  const projectId = app.workspace.state().directories[0].id;
  app.server.listen(0, '127.0.0.1');
  await new Promise((resolve) => app.server.once('listening', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  // Act
  const settings = app.loop.shareTarget({ directoryId: projectId, path: 'settings.py' });
  const plain = app.loop.shareTarget({ directoryId: projectId, path: 'app.py' });
  const editor = await (await fetch(`${base}/api/dependency-objects/${settings.objectId}/document?version=${settings.versionId}`)).json();

  // Assert
  assert.deepEqual(settings.keyLines, [{ line: 2, kind: 'API key' }]);
  assert.deepEqual(plain.keyLines, []);
  assert.deepEqual(editor.keyLines, [{ line: 2, kind: 'API key' }]);
});
