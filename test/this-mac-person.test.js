import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApplication } from '../src/server.js';

const DESKTOP = { id: 'human:desktop', displayName: 'Desktop', actorType: 'HUMAN_SELF' };

function scratch() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-this-mac-person-'));
}

function nameOf(app, id) {
  return app.timeline.db.prepare('SELECT display_name FROM actors WHERE id = ?').get(id)?.display_name;
}

test('The Mac app\'s own edits are named by the person, never "Desktop"', async (t) => {
  // Arrange
  const dataDir = scratch();
  const app = createApplication({ dataDir, watchProjects: false, syncConnections: false, port: 0 });
  t.after(() => { app.close?.(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  app.authorship.identity.update({ name: 'Ada Lovelace' });

  // Act
  app.timeline.upsertActor(DESKTOP);

  // Assert
  assert.equal(nameOf(app, 'human:desktop'), 'Ada Lovelace');
});

test('Changes recorded as "Desktop" before take the person\'s name when Lasso starts', async (t) => {
  // Arrange
  const dataDir = scratch();
  const first = createApplication({ dataDir, watchProjects: false, syncConnections: false, port: 0 });
  first.timeline.db.prepare(`INSERT INTO actors(id, display_name, actor_type, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name`).run(DESKTOP.id, 'Desktop', 'HUMAN_SELF', new Date().toISOString());
  first.authorship.identity.update({ name: 'Grace Hopper' });
  first.close?.();

  // Act
  const app = createApplication({ dataDir, watchProjects: false, syncConnections: false, port: 0 });
  t.after(() => { app.close?.(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  // Assert
  assert.equal(nameOf(app, 'human:desktop'), 'Grace Hopper');
});

test('A new name in the record settings renames this Mac\'s person at once', async (t) => {
  // Arrange
  const dataDir = scratch();
  const app = createApplication({ dataDir, watchProjects: false, syncConnections: false, port: 0 });
  t.after(() => { app.close?.(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  app.timeline.upsertActor(DESKTOP);

  // Act
  app.authorship.rename({ name: 'Katherine Johnson' });

  // Assert
  assert.equal(nameOf(app, 'human:desktop'), 'Katherine Johnson');
});

test('Other people and agents keep the names they were given', async (t) => {
  // Arrange
  const dataDir = scratch();
  const app = createApplication({ dataDir, watchProjects: false, syncConnections: false, port: 0 });
  t.after(() => { app.close?.(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  app.authorship.identity.update({ name: 'Ada Lovelace' });

  // Act
  app.timeline.upsertActor({ id: 'human:sam', displayName: 'Sam', actorType: 'HUMAN_COLLABORATOR' });
  app.timeline.upsertActor({ id: 'agent:claude', displayName: 'Claude', actorType: 'AI_AGENT' });

  // Assert
  assert.equal(nameOf(app, 'human:sam'), 'Sam');
  assert.equal(nameOf(app, 'agent:claude'), 'Claude');
});
