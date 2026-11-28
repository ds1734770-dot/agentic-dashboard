import assert from 'node:assert/strict';
import test from 'node:test';
import { CATALOG, OPEN_MODELS } from '../server/agents/catalog.js';
import { openModelLaunch, scanSystem } from '../server/discovery.js';

test('catalog ids and terminal kinds are unique', () => {
  const ids = [...CATALOG.map((c) => c.id), ...OPEN_MODELS.map((m) => m.id)];
  assert.equal(new Set(ids).size, ids.length);
  const kinds = CATALOG.filter((c) => c.terminal).map((c) => c.terminal.kindId);
  assert.equal(new Set(kinds).size, kinds.length);
});

test('headless definitions build argument arrays that contain the prompt', () => {
  for (const c of CATALOG) {
    if (!c.headless || c.headless === 'builtin') continue;
    const args = c.headless.args('hello world', { write: false });
    assert.ok(Array.isArray(args) && args.includes('hello world'), c.id);
  }
});

test('cursor only gets --force when the task is allowed to write', () => {
  const cursor = CATALOG.find((c) => c.id === 'cursor-agent');
  assert.ok(!cursor.headless.args('x', { write: false }).includes('--force'));
  assert.ok(cursor.headless.args('x', { write: true }).includes('--force'));
});

test('scan finds nothing and leaks nothing on an empty environment', async () => {
  const secret = 'sk-test-SECRET-VALUE-123';
  const r = await scanSystem({ PATH: '/nonexistent', ZAI_API_KEY: secret, DASHBOARD_PASSWORD: 'hunter2hunter2' });
  const text = JSON.stringify(r);
  assert.ok(!text.includes(secret), 'key value must never appear in a scan result');
  assert.ok(!text.includes('hunter2'), 'dashboard secrets must never appear');
  const glm = r.openModels.find((m) => m.id === 'glm');
  assert.equal(glm.hasKey, true);
  assert.equal(glm.keyName, 'ZAI_API_KEY');
});

test('GLM launches Claude Code against the Z.ai endpoint with the key only in the child env', () => {
  const launch = openModelLaunch('glm', { ZAI_API_KEY: 'abc' });
  assert.equal(launch.via, 'claude-code');
  assert.equal(launch.env.ANTHROPIC_BASE_URL, 'https://api.z.ai/api/anthropic');
  assert.equal(launch.env.ANTHROPIC_AUTH_TOKEN, 'abc');
  assert.equal(openModelLaunch('glm', {}), null);
  assert.equal(openModelLaunch('nope', { ZAI_API_KEY: 'abc' }), null);
});
