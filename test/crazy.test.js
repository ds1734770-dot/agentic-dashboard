import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chooseRoles, headroomOf, markBlocked, markBuilt, pinFor, readQueue } from '../server/crazy.js';

const usage = (claude, chatgpt) => ({
  providers: [
    claude != null && { key: 'claude', state: 'ok', limits: [{ id: 'five_hour', percent: claude }, { id: 'seven_day', percent: 10 }, { id: 'seven_day_opus', percent: 99 }] },
    chatgpt != null && { key: 'chatgpt', state: 'ok', limits: [{ id: 'primary', percent: chatgpt }, { id: 'secondary', percent: 5 }] },
  ].filter(Boolean),
});
const both = { 'claude-code': true, codex: true };

test('the agent with more room builds, the other plans (Claude 80% used, Codex 0%)', () => {
  const r = chooseRoles(headroomOf(usage(80, 0)), both, 10);
  assert.equal(r.executor, 'codex');
  assert.equal(r.planner, 'claude-code');
});

test('and the other way round', () => {
  const r = chooseRoles(headroomOf(usage(0, 80)), both, 10);
  assert.equal(r.executor, 'claude-code');
  assert.equal(r.planner, 'codex');
});

test('the Opus-only weekly bar never blocks (we run Sonnet)', () => {
  assert.equal(headroomOf(usage(20, 50))['claude-code'].free, 80);
});

test('a nearly exhausted planner does not plan: the builder does both jobs', () => {
  const r = chooseRoles(headroomOf(usage(99, 10)), both, 10);
  assert.equal(r.executor, 'codex');
  assert.equal(r.planner, 'codex');
});

test('stops cleanly when even the best agent is under the minimum', () => {
  const r = chooseRoles(headroomOf(usage(96, 95)), both, 10);
  assert.ok(r.stop && !r.executor);
});

test('one signed-in agent plans and builds alone; none means stop', () => {
  const one = chooseRoles(headroomOf(usage(30, null)), both, 10);
  assert.deepEqual([one.planner, one.executor], ['claude-code', 'claude-code']);
  assert.ok(chooseRoles(headroomOf({ providers: [] }), both, 10).stop);
});

test('an agent that is signed in but not installed here is never chosen', () => {
  const r = chooseRoles(headroomOf(usage(80, 0)), { 'claude-code': true, codex: false }, 10);
  assert.equal(r.executor, 'claude-code');
});

test('an expired login is ignored, not guessed at', () => {
  const h = headroomOf({ providers: [{ key: 'claude', state: 'ok', limits: [{ id: 'five_hour', percent: 50 }] }, { key: 'chatgpt', state: 'expired' }] });
  assert.equal(chooseRoles(h, both, 10).executor, 'claude-code');
});

test('pins: Sonnet high for Claude, newest Astra high for Codex', () => {
  const k = { agents: { 'claude-code': { defaultModel: 'sonnet' }, codex: { defaultModel: 'gpt-6.2-sol', models: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6.2-astra' }, { id: 'gpt-6-astra' }] } } };
  const pin = pinFor(k, { claudeModel: 'sonnet', claudeEffort: 'high', codexModel: '', codexEffort: 'high' });
  assert.deepEqual(pin['claude-code'], { model: 'sonnet', effort: 'high' });
  assert.deepEqual(pin.codex, { model: 'gpt-6.2-astra', effort: 'high' });
});

test('vault round trip with the real check_ideas.py: build, record path, idea is then skipped', async () => {
  const vault = await fs.mkdtemp(path.join(os.tmpdir(), 'crazy-'));
  const ideasDir = path.join(vault, 'Crazy Ideas');
  await fs.mkdir(path.join(ideasDir, 'Ideas'), { recursive: true });
  await fs.copyFile('/Users/srinu/Documents/FRIDAY/FRIDAY/05 Knowledge/Crazy Ideas/check_ideas.py', path.join(ideasDir, 'check_ideas.py')).catch(() => null);
  if (!(await fs.access(path.join(ideasDir, 'check_ideas.py')).then(() => true, () => false))) return; // checker not on this machine
  await fs.writeFile(path.join(ideasDir, 'Crazy Ideas.md'), '# x\n<!-- QUEUE:START -->\n<!-- QUEUE:END -->\n');
  const note = (pr) => `---\ntype: crazy-idea\nstatus: idea\nproject_path: \ncaptured: 2026-11-27\npriority: ${pr}\n---\n\n# T\n\n## Log\n- captured\n`;
  await fs.writeFile(path.join(ideasDir, 'Ideas', 'Alpha.md'), note(1));
  await fs.writeFile(path.join(ideasDir, 'Ideas', 'Beta.md'), note(2));

  let q = await readQueue(ideasDir);
  assert.deepEqual(q.items.map((i) => [i.name, i.status]), [['Alpha', 'idea'], ['Beta', 'idea']]);

  const proj = path.join(vault, 'Projects', 'Alpha');
  await fs.mkdir(proj, { recursive: true });
  await markBuilt(ideasDir, 'Alpha', proj, 'planner Claude, builder Codex');
  q = await readQueue(ideasDir);
  assert.equal(q.built, 1);
  assert.equal(q.items.find((i) => i.name === 'Alpha').status, 'built');
  assert.equal(q.items.find((i) => i.status !== 'built').name, 'Beta');
  const text = await fs.readFile(path.join(ideasDir, 'Ideas', 'Alpha.md'), 'utf8');
  assert.match(text, new RegExp(`^project_path: ${proj.replace(/[/.]/g, '\\$&')}$`, 'm'));
  assert.match(text, /built by Delta Crazy session/);

  // a deleted project folder means "not built" again, exactly as the vault rule says
  await fs.rm(proj, { recursive: true });
  assert.equal((await readQueue(ideasDir)).items.find((i) => i.name === 'Alpha').status, 'path-missing');

  await markBlocked(ideasDir, 'Beta', 'Blocked: needs a paid API');
  q = await readQueue(ideasDir);
  assert.equal(q.items.find((i) => i.name === 'Beta').status, 'building');
  await fs.rm(vault, { recursive: true });
});
