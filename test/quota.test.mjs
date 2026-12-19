import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { initialize } from '../src/project.mjs';
import { readCodex } from '../.agents/skills/quota-handoff/scripts/clients.mjs';
import { codexLimit, agyLimit } from '../.agents/skills/quota-handoff/scripts/limits.mjs';

const weekly = { usedPercent: 99, windowDurationMins: 10080 };
const fiveHours = { usedPercent: 85, windowDurationMins: 300, resetsAt: 1730947200 };
const agy = {
  status: 'SUCCESS',
  command: { data: { groups: [
    { name: 'Gemini Models', buckets: [
      { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.01 },
      { id: 'gemini-5h', window: '5h', remaining_fraction: 0.15 },
    ] },
    { name: 'Claude and GPT models', buckets: [
      { id: '3p-5h', window: '5h', remaining_fraction: 0.14999 },
    ] },
  ] } },
};

test('Codex selects 300 minutes in either slot, honors exactly 15%, ignores unrelated pools', () => {
  const limit = codexLimit({
    rateLimits: { primary: weekly },
    rateLimitsByLimitId: { codex: { primary: weekly, secondary: fiveHours }, other: { primary: weekly } },
  });
  assert.deepEqual(limit, {
    action: 'continue', window: '5h', remainingPercent: 15,
    resetAt: new Date(fiveHours.resetsAt * 1000).toISOString(),
  });
  assert.equal(codexLimit({ rateLimits: { primary: { ...fiveHours, usedPercent: 85.01 } } }).action, 'handoff');
  assert.equal(codexLimit({ rateLimits: { primary: weekly } }).action, 'handoff');
});

test('agy checks the selected group or the lowest five-hour balance without rounding', () => {
  assert.equal(agyLimit(agy, 'gemini').remainingPercent, 15);
  assert.equal(agyLimit(agy, 'Gemini Models').action, 'continue');
  assert.equal(agyLimit(agy, '3p').action, 'handoff');
  assert.equal(agyLimit(agy).group, 'Claude and GPT models');
  assert.equal(agyLimit(agy).action, 'handoff');
  const noFiveHour = structuredClone(agy);
  noFiveHour.command.data.groups[0].buckets.pop();
  assert.equal(agyLimit(noFiveHour, 'gemini').window, 'weekly');
  assert.equal(agyLimit(noFiveHour, 'gemini').remainingPercent, 1);
});

test('unknown or malformed data never silently passes', () => {
  assert.throws(() => codexLimit({}));
  for (const usedPercent of [null, NaN, -1, '1', 101]) {
    assert.throws(() => codexLimit({ rateLimits: { primary: { usedPercent } } }));
  }
  assert.throws(() => agyLimit(agy, 'absent'));
  assert.throws(() => agyLimit({ ...agy, status: 'ERROR' }));
  assert.throws(() => agyLimit({ command: { data: { groups: [] } } }));
});

test('Codex client initializes, ignores notifications, reads quota and closes stdin', async () => {
  const fakeServer = `
    const expected = ['initialize', 'initialized', 'account/rateLimits/read'];
    const lines = require('node:readline').createInterface({ input: process.stdin });
    lines.on('line', line => {
      const { id, method } = JSON.parse(line);
      if (method !== expected.shift()) process.exit(1);
      console.log(JSON.stringify({ method: 'notification' }));
      if (id) console.log(JSON.stringify({ id, result: { rateLimits: { primary: ${JSON.stringify(weekly)} } } }));
    });
  `;
  const limits = await readCodex([process.execPath, '-e', fakeServer]);
  assert.deepEqual(limits.rateLimits.primary, weekly);
  await assert.rejects(readCodex([process.execPath, '-e', 'process.exit(1)']));
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'workflow-skill-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initialize(root);
  const scripts = join(root, '.agents/skills/quota-handoff/scripts');
  // Keep the installed check entry point intact and replace only the external CLIs.
  writeFileSync(join(scripts, 'clients.mjs'), `
    export const readAgy = () => (${JSON.stringify(agy)});
    export const readCodex = () => ({rateLimits: {primary: ${JSON.stringify(weekly)}}});
  `);
  const run = (...args) => {
    const result = spawnSync(process.execPath, [join(scripts, 'check.mjs'), ...args], {
      cwd: tmpdir(), encoding: 'utf8',
    });
    assert.equal(result.stderr, '');
    return { code: result.status, ...JSON.parse(result.stdout) };
  };
  return { root, run, handoff: join(root, '.docs/handoff.md') };
}

test('installed script signals handoff and creates one project-local draft without overwriting notes', t => {
  const { run, handoff } = fixture(t);
  assert.equal(run('agy', 'gemini').code, 0);
  assert.equal(run('agy', 'unknown').code, 2);
  assert.equal(run().action, 'unknown');
  assert.ok(!existsSync(handoff));
  const result = run('agy', '3p');
  assert.equal(result.code, 15);
  assert.equal(result.draft, 'created');
  assert.match(readFileSync(handoff, 'utf8'), /agy \(Claude and GPT models\) · 5h/);
  writeFileSync(handoff, '已有的验证结论');
  const second = run('codex');
  assert.equal(second.draft, 'existing');
  assert.equal(second.code, 15);
  assert.equal(readFileSync(handoff, 'utf8'), '已有的验证结论');
});

test('a missing docs directory cannot mask a low quota', t => {
  const { root, run } = fixture(t);
  rmSync(join(root, '.docs'), { recursive: true });
  const result = run('codex');
  assert.equal(result.code, 15);
  assert.equal(result.action, 'handoff');
  assert.equal(result.draft, 'failed');
});
