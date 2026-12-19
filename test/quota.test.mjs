import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { initialize } from '../src/project.mjs';
import { parseDevinCredentials, readCodex, readDevin, readDevinClientVersion } from '../.agents/skills/quota-handoff/scripts/clients.mjs';
import { agyLimit, codexLimit, devinLimit, parseLimit } from '../.agents/skills/quota-handoff/scripts/limits.mjs';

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

function caught(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  assert.fail('expected an error');
}

async function caughtAsync(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail('expected an error');
}

function devinResponse(planInfo) {
  return { userStatus: { planStatus: { planInfo: { billingStrategy: 'BILLING_STRATEGY_QUOTA', ...planInfo } } } };
}

test('parseLimit accepts numbers and strict numeric strings with optional percent', () => {
  for (const [input, expected] of [[10, 10], [12.5, 12.5], ['10', 10], [' 10% ', 10], ['12.5', 12.5]]) {
    assert.equal(parseLimit(input), expected);
  }
  for (const input of [0, 100, -1, NaN, Infinity, true, [], '0', '100', 'abc', '10%%', '1e2', '', null, undefined]) {
    assert.throws(() => parseLimit(input), /预警线需为大于 0 且小于 100/);
  }
});

test('Codex selects 300 minutes in either slot, honors thresholds, ignores unrelated pools', () => {
  const limit = codexLimit({
    rateLimits: { primary: weekly },
    rateLimitsByLimitId: { codex: { primary: weekly, secondary: fiveHours }, other: { primary: weekly } },
  });
  assert.deepEqual(limit, {
    action: 'continue', threshold: 15, window: '5h', remainingPercent: 15,
    resetAt: new Date(fiveHours.resetsAt * 1000).toISOString(),
  });
  assert.equal(codexLimit({ rateLimits: { primary: { ...fiveHours, usedPercent: 85.01 } } }).action, 'handoff');
  assert.equal(codexLimit({ rateLimits: { primary: weekly } }).action, 'handoff');
  const atTen = { rateLimits: { primary: { ...fiveHours, usedPercent: 90 } } };
  assert.equal(codexLimit(atTen, 10).action, 'continue');
  assert.equal(codexLimit(atTen, 25).action, 'handoff');
  assert.equal(codexLimit(atTen, '10%').threshold, 10);
});

test('agy checks the selected group or lowest balance with custom thresholds without rounding', () => {
  assert.equal(agyLimit(agy, 'gemini').remainingPercent, 15);
  assert.equal(agyLimit(agy, 'Gemini Models').action, 'continue');
  assert.equal(agyLimit(agy, '3p').action, 'handoff');
  assert.equal(agyLimit(agy).group, 'Claude and GPT models');
  assert.equal(agyLimit(agy).action, 'handoff');
  assert.equal(agyLimit(agy, 'gemini', 10).action, 'continue');
  assert.equal(agyLimit(agy, 'gemini', 15).action, 'continue');
  assert.equal(agyLimit(agy, 'gemini', 25).action, 'handoff');
  const noFiveHour = structuredClone(agy);
  noFiveHour.command.data.groups[0].buckets.pop();
  assert.equal(agyLimit(noFiveHour, 'gemini').window, 'weekly');
  assert.equal(agyLimit(noFiveHour, 'gemini').remainingPercent, 1);
});

test('devinLimit chooses the lower daily or weekly window and accepts strings or numbers', () => {
  const result = devinLimit(devinResponse({
    dailyQuotaRemainingPercent: '40',
    dailyQuotaResetAtUnix: '1730947200',
    weeklyQuotaRemainingPercent: 22.5,
    weeklyQuotaResetAtUnix: 1731552000,
  }), 25);
  assert.equal(result.action, 'handoff');
  assert.equal(result.window, 'weekly');
  assert.equal(result.remainingPercent, 22.5);
  assert.equal(result.threshold, 25);
  assert.equal(result.resetAt, new Date(1731552000000).toISOString());

  const dailyOnly = devinLimit(devinResponse({
    hideWeeklyQuota: true,
    dailyQuotaRemainingPercent: 25,
    dailyQuotaResetAtUnix: 1730947200,
  }), 25);
  assert.equal(dailyOnly.action, 'continue');
  assert.equal(dailyOnly.window, 'daily');

  const weeklyOnly = devinLimit(devinResponse({
    hideDailyQuota: true,
    weeklyQuotaRemainingPercent: 9,
    weeklyQuotaResetAtUnix: 1731552000,
  }), 10);
  assert.equal(weeklyOnly.action, 'handoff');
  assert.equal(weeklyOnly.window, 'weekly');
});

test('devinLimit treats protojson omitted zero as exhausted and supports live response placement', () => {
  const omitted = devinLimit(devinResponse({ dailyQuotaResetAtUnix: 1730947200, hideWeeklyQuota: true }));
  assert.equal(omitted.remainingPercent, 0);
  assert.equal(omitted.action, 'handoff');

  const liveShape = {
    userStatus: { planStatus: {
      planInfo: { billingStrategy: 'BILLING_STRATEGY_QUOTA' },
      dailyQuotaRemainingPercent: 30,
      weeklyQuotaRemainingPercent: 22,
      weeklyQuotaResetAtUnix: '1731552000',
    } },
  };
  const live = devinLimit(liveShape);
  assert.equal(live.window, 'weekly');
  assert.equal(live.remainingPercent, 22);
});

test('devinLimit rejects non-quota plans, missing windows and malformed fields', () => {
  assert.throws(() => devinLimit({}), /未返回订阅额度/);
  assert.throws(() => devinLimit(devinResponse({ billingStrategy: 'BILLING_STRATEGY_SEATS' })), /不是按额度窗口计费/);
  assert.throws(() => devinLimit(devinResponse({})), /未返回可用的日\/周额度窗口/);
  assert.throws(() => devinLimit(devinResponse({ hideDailyQuota: true, hideWeeklyQuota: true })), /未返回可用的日\/周额度窗口/);
  assert.throws(() => devinLimit(devinResponse({ dailyQuotaRemainingPercent: '12%' })), /额度字段无效/);
  assert.throws(() => devinLimit(devinResponse({ dailyQuotaRemainingPercent: 101 })), /额度字段无效/);
  assert.throws(() => devinLimit(devinResponse({ dailyQuotaResetAtUnix: -1 })), /额度字段无效/);
  assert.throws(() => devinLimit(devinResponse({ dailyQuotaResetAtUnix: '1.5' })), /额度字段无效/);
  assert.throws(() => devinLimit(devinResponse({ dailyQuotaRemainingPercent: true })), /额度字段无效/);
  assert.throws(() => devinLimit(devinResponse({ dailyQuotaResetAtUnix: false })), /额度字段无效/);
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

test('parseDevinCredentials parses strict top-level TOML strings without leaking secrets', () => {
  assert.deepEqual(parseDevinCredentials('windsurf_api_key = "Bearer abc-123" # comment'), {
    apiKey: 'abc-123', apiOrigin: 'https://server.codeium.com',
  });
  assert.deepEqual(parseDevinCredentials("windsurf_api_key = 'abc-123'\napi_server_url = 'https://server.codeium.com/'"), {
    apiKey: 'abc-123', apiOrigin: 'https://server.codeium.com',
  });
  assert.deepEqual(parseDevinCredentials('windsurf_api_key = "abc\\u002d123"'), {
    apiKey: 'abc-123', apiOrigin: 'https://server.codeium.com',
  });
  assert.throws(() => parseDevinCredentials('[auth]\nwindsurf_api_key = "abc"'), /无法读取 Devin CLI 登录凭据/);
  const badUrl = 'https://evil.example/api';
  const error = caught(() => parseDevinCredentials(`windsurf_api_key = "secret"\napi_server_url = "${badUrl}"`));
  assert.match(error.message, /API 地址不受支持/);
  assert.ok(!error.message.includes(badUrl) && !error.message.includes('secret'));
  for (const text of ['', 'windsurf_api_key = ""', 'windsurf_api_key = "two words"', 'windsurf_api_key = abc',
    "windsurf_api_key = 'ab'cd'"]) {
    const failure = caught(() => parseDevinCredentials(text));
    assert.equal(failure.message, '无法读取 Devin CLI 登录凭据，请重新运行 devin auth login。');
  }
});

async function devinFixture(t, text = 'windsurf_api_key = "Bearer test-key"') {
  const root = mkdtempSync(join(tmpdir(), 'devin-credentials-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'credentials.toml');
  writeFileSync(file, text);
  return file;
}

test('readDevinClientVersion accepts strict cached versions and falls back safely', t => {
  const root = mkdtempSync(join(tmpdir(), 'devin-cache-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const variable = process.platform === 'win32' ? 'LOCALAPPDATA' : 'XDG_CACHE_HOME';
  const previous = process.env[variable];
  t.after(() => {
    if (previous === undefined) delete process.env[variable];
    else process.env[variable] = previous;
  });
  process.env[variable] = root;
  const file = join(root, 'devin', 'cli', 'cached_version.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '{"latest":"3000.17.20"}');
  assert.equal(readDevinClientVersion(), '3000.17.20');
  writeFileSync(file, '{"latest":"3000.17.20.1"}');
  assert.equal(readDevinClientVersion(), '0.0.0');
  writeFileSync(file, 'not json');
  assert.equal(readDevinClientVersion(), '0.0.0');
});

test('readDevin sends the exact Connect-RPC request and parses JSON', async t => {
  const credentialsPath = await devinFixture(t);
  const payload = devinResponse({ dailyQuotaRemainingPercent: 42 });
  const calls = [];
  const result = await readDevin({
    credentialsPath,
    clientVersion: '1.2.3',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
    },
  });
  assert.deepEqual(result, payload);
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  assert.equal(url, 'https://server.codeium.com/exa.seat_management_pb.SeatManagementService/GetUserStatus');
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.deepEqual(options.headers, {
    accept: 'application/json',
    'content-type': 'application/json',
    'connect-protocol-version': '1',
  });
  assert.deepEqual(JSON.parse(options.body), { metadata: {
    apiKey: 'test-key', ideName: 'devin', ideVersion: '1.2.3', extensionVersion: '1.2.3', locale: 'en',
  } });
  assert.ok(options.signal instanceof AbortSignal);
});

test('readDevin uses fixed errors that never echo credentials, URLs or response bodies', async t => {
  const credentialsPath = await devinFixture(t);
  const missing = join(tmpdir(), 'definitely-missing-devin-credentials.toml');
  await assert.rejects(readDevin({ credentialsPath: missing }), /未找到 Devin CLI 登录凭据/);
  const oversized = await devinFixture(t, `windsurf_api_key = "${'x'.repeat(65536)}"`);
  await assert.rejects(readDevin({ credentialsPath: oversized }), /无法读取 Devin CLI 登录凭据/);
  const junctionRoot = mkdtempSync(join(tmpdir(), 'devin-credential-link-'));
  t.after(() => rmSync(junctionRoot, { recursive: true, force: true }));
  mkdirSync(join(junctionRoot, 'target'));
  symlinkSync(join(junctionRoot, 'target'), join(junctionRoot, 'credentials.toml'), 'junction');
  await assert.rejects(readDevin({ credentialsPath: join(junctionRoot, 'credentials.toml') }), /无法读取 Devin CLI 登录凭据/);

  const forbidden = 'response-body-secret';
  const http = await caughtAsync(readDevin({
    credentialsPath,
    fetchImpl: async () => ({ ok: false, status: 403, text: async () => forbidden }),
  }));
  assert.equal(http.message, '无法查询 Devin 订阅额度（HTTP 403），请检查登录状态。');
  assert.ok(!http.message.includes(forbidden) && !http.message.includes('test-key'));

  await assert.rejects(readDevin({
    credentialsPath,
    fetchImpl: async () => { throw Object.assign(new Error('network secret'), { name: 'TypeError' }); },
  }), /^Error: 无法连接 Devin 服务，请检查网络。$/);
  await assert.rejects(readDevin({
    credentialsPath,
    fetchImpl: async () => { throw Object.assign(new Error('timeout secret'), { name: 'TimeoutError' }); },
  }), /^Error: Devin 额度查询超时，请检查网络。$/);
  await assert.rejects(readDevin({
    credentialsPath,
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => 'not json' }),
  }), /未返回有效 JSON/);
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

function fixture(t, devinPercent = 12) {
  const root = mkdtempSync(join(tmpdir(), 'workflow-skill-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initialize(root);
  const scripts = join(root, '.agents/skills/quota-handoff/scripts');
  const mock = percent => `
    export const readAgy = () => (${JSON.stringify(agy)});
    export const readCodex = () => ({rateLimits: {primary: ${JSON.stringify(weekly)}}});
    export const readDevin = () => (${JSON.stringify(devinResponse({
      dailyQuotaRemainingPercent: percent,
      dailyQuotaResetAtUnix: 1730947200,
      hideWeeklyQuota: true,
    }))});
  `;
  writeFileSync(join(scripts, 'clients.mjs'), mock(devinPercent));
  const run = (...args) => {
    const result = spawnSync(process.execPath, [join(scripts, 'check.mjs'), ...args], {
      cwd: tmpdir(), encoding: 'utf8',
    });
    assert.equal(result.stderr, '');
    return { code: result.status, ...JSON.parse(result.stdout) };
  };
  return {
    root,
    scripts,
    run,
    handoff: join(root, '.docs/handoff.md'),
    mock,
    config: join(root, '.agents/skills/quota-handoff/config.json'),
  };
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
  assert.match(readFileSync(handoff, 'utf8'), /agy \(Claude and GPT models\) · 5h 剩余 14\.999%（预警线 15%）/);
  writeFileSync(handoff, '已有的验证结论');
  const second = run('codex');
  assert.equal(second.draft, 'existing');
  assert.equal(second.code, 15);
  assert.equal(readFileSync(handoff, 'utf8'), '已有的验证结论');
});

test('installed script honors custom config.json, fallback default and invalid config', t => {
  const { root, run, handoff, config } = fixture(t, 12);
  writeFileSync(config, '{\n  "limit": 20\n}\n');
  let result = run('devin');
  assert.equal(result.code, 15);
  assert.equal(result.action, 'handoff');
  assert.equal(result.threshold, 20);
  assert.match(readFileSync(handoff, 'utf8'), /预警线 20%/);
  rmSync(handoff);

  writeFileSync(config, '{\n  "limit": 10\n}\n');
  result = run('devin');
  assert.equal(result.code, 0);
  assert.equal(result.action, 'continue');
  assert.equal(result.threshold, 10);

  rmSync(config);
  result = run('agy', 'gemini');
  assert.equal(result.code, 0);
  assert.equal(result.threshold, 15);

  writeFileSync(config, '{invalid');
  result = run('devin');
  assert.equal(result.code, 2);
  assert.equal(result.action, 'unknown');
  assert.match(result.message, /配置/);

  rmSync(config);
  const outside = join(root, 'config-target');
  mkdirSync(outside);
  symlinkSync(outside, config, 'junction');
  result = run('devin');
  assert.equal(result.code, 2);
  assert.equal(result.action, 'unknown');
  assert.match(result.message, /配置文件不可用/);
});

test('check.mjs devin works end-to-end with a mocked client and creates a low-quota draft', t => {
  const { run, handoff } = fixture(t, 12);
  const result = run('devin');
  assert.equal(result.code, 15);
  assert.equal(result.provider, 'devin');
  assert.equal(result.window, 'daily');
  assert.equal(result.remainingPercent, 12);
  assert.equal(result.draft, 'created');
  assert.match(readFileSync(handoff, 'utf8'), /devin · daily 剩余 12%（预警线 15%）/);
  assert.equal(run('devin', 'extra').code, 2);
});

test('a missing docs directory cannot mask a low quota', t => {
  const { root, run } = fixture(t);
  rmSync(join(root, '.docs'), { recursive: true });
  const result = run('codex');
  assert.equal(result.code, 15);
  assert.equal(result.action, 'handoff');
  assert.equal(result.draft, 'failed');
});
