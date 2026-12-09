import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';

test('a prediction says how long the server spent finding it', async (t) => {
  // Arrange
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-predict-timing-'));
  const folder = path.join(sandbox, 'Finance');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'budget.csv'), 'Item,Amount\nOffice Supplies,120\n');
  const app = createApplication({ dataDir: path.join(sandbox, 'data'), watchProjects: false, port: 0 });
  t.after(async () => { await app.close(); fs.rmSync(sandbox, { recursive: true, force: true }); });
  await app.workspace.add([folder]);
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));

  // Act
  const response = await fetch(`http://127.0.0.1:${app.server.address().port}/api/workspace/dependencies/predict`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Office Supp', cursor: 11 }),
  });
  const body = await response.json();

  // Assert
  assert.equal(response.status, 200);
  assert.ok(body.prediction, 'the prediction keeps its place in the answer');
  assert.equal(typeof body.serverMs, 'number');
  assert.ok(body.serverMs >= 0 && body.serverMs < 10_000, `serverMs was ${body.serverMs}`);
});
