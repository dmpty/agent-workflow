import { execFile, spawn } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const timeout = 20_000;
const credentialError = () => new Error('无法读取 Devin CLI 登录凭据，请重新运行 devin auth login。');

function codexCommand() {
  const runtime = process.env.CODEX_APP_RUNTIME_CLI_PATH;
  if (runtime && isAbsolute(runtime) && existsSync(runtime)) return [runtime];
  // Windows npm installs a .cmd shim. Launch its JS entry directly without a shell.
  if (process.platform === 'win32') {
    for (const dir of (process.env.PATH || '').split(delimiter).filter(isAbsolute)) {
      const exe = join(dir, 'codex.exe');
      if (existsSync(exe)) return [exe];
      const js = join(dir, 'node_modules/@openai/codex/bin/codex.js');
      if (existsSync(js)) return [process.execPath, js];
    }
  }
  return ['codex'];
}

export async function readAgy() {
  let stdout;
  try {
    ({ stdout } = await promisify(execFile)('agy', ['usage', '--json'], { timeout, windowsHide: true }));
  } catch {
    throw new Error('无法读取 agy 额度，请检查 agy usage --json、登录状态和网络。');
  }
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error('agy usage --json 未返回有效 JSON。');
  }
}

export function readCodex([command, ...args] = codexCommand()) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args, 'app-server'], {
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    });
    const lines = createInterface({ input: child.stdout });
    let settled = false;
    let timer;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    timer = setTimeout(() => {
      finish(reject, new Error('Codex 额度查询超时，请检查网络。'));
      child.kill();
    }, timeout);
    timer.unref?.();
    const fail = () => finish(reject, new Error('无法查询 Codex 订阅额度，请检查 CLI、ChatGPT 登录与网络。'));
    const send = message => child.stdin.write(JSON.stringify(message) + '\n');
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.on('close', fail);
    lines.on('line', line => {
      let reply;
      try {
        reply = JSON.parse(line);
      } catch {
        return;
      }
      if (reply?.id !== 1 && reply?.id !== 2) return;
      if (reply.error || !reply.result) {
        fail();
      } else if (reply.id === 1) {
        send({ method: 'initialized' });
        send({ method: 'account/rateLimits/read', id: 2 });
        return;
      } else {
        finish(resolve, reply.result);
      }
      lines.close();
      child.stdin.end();
    });
    send({ id: 1, method: 'initialize', params: {
      clientInfo: { name: 'agent_workflow', version: '1.0.0' },
    } });
  });
}

function stripTomlComment(line) {
  let quote = null;
  let escaped = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (quote === '"' && escaped) {
      escaped = false;
    } else if (quote === '"' && char === '\\') {
      escaped = true;
    } else if (quote && char === quote) {
      quote = null;
    } else if (!quote && (char === '"' || char === "'")) {
      quote = char;
    } else if (!quote && char === '#') {
      return line.slice(0, index);
    }
  }
  return line;
}

function parseTomlString(value) {
  value = value.trim();
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2 && !value.slice(1, -1).includes("'")) {
    return value.slice(1, -1);
  }
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      return JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function parseDevinCredentials(text, expectedOrigin = 'https://server.codeium.com') {
  const values = {};
  const present = new Set();
  for (const original of String(text).split(/\r?\n/)) {
    const line = stripTomlComment(original).trim();
    if (!line) continue;
    if (line.startsWith('[')) break;
    const match = line.match(/^([A-Za-z0-9_]+)\s*=\s*(.+)$/);
    if (!match) continue;
    if (match[1] === 'windsurf_api_key' || match[1] === 'api_server_url') {
      present.add(match[1]);
      values[match[1]] = parseTomlString(match[2]);
    }
  }
  if (present.has('api_server_url')) {
    if (typeof values.api_server_url !== 'string' ||
        values.api_server_url.replace(/\/+$/, '') !== expectedOrigin) {
      throw new Error('Devin 凭据中的 API 地址不受支持，请使用官方 Devin CLI 重新登录。');
    }
  }
  const apiKey = typeof values.windsurf_api_key === 'string'
    ? values.windsurf_api_key.replace(/^bearer\s+/i, '').trim()
    : '';
  if (!apiKey || !/^[\x21-\x7e]+$/.test(apiKey)) throw credentialError();
  return { apiKey, apiOrigin: expectedOrigin };
}

export function devinCredentialsPath() {
  if (process.platform === 'win32') {
    return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'devin', 'credentials.toml');
  }
  const xdg = process.env.XDG_DATA_HOME;
  const base = xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'share');
  return join(base, 'devin', 'credentials.toml');
}

export function readDevinClientVersion() {
  const base = process.platform === 'win32'
    ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    : process.env.XDG_CACHE_HOME && isAbsolute(process.env.XDG_CACHE_HOME)
      ? process.env.XDG_CACHE_HOME
      : join(homedir(), '.cache');
  try {
    const file = join(base, 'devin', 'cli', 'cached_version.json');
    const entry = lstatSync(file, { throwIfNoEntry: false });
    if (!entry || entry.isSymbolicLink() || !entry.isFile() || entry.size > 4096) return '0.0.0';
    const data = JSON.parse(readFileSync(file, 'utf8'));
    const version = typeof data === 'string' ? data : data?.version ?? data?.latest;
    return typeof version === 'string' && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(version) ? version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export async function readDevin({
  credentialsPath = devinCredentialsPath(),
  fetchImpl = fetch,
  apiOrigin = 'https://server.codeium.com',
  clientVersion,
} = {}) {
  const entry = lstatSync(credentialsPath, { throwIfNoEntry: false });
  if (!entry) throw new Error('未找到 Devin CLI 登录凭据，请先运行 devin auth login。');
  if (entry.isSymbolicLink() || !entry.isFile() || entry.size > 65536) throw credentialError();
  const { apiKey } = parseDevinCredentials(readFileSync(credentialsPath, 'utf8'), apiOrigin);
  const version = clientVersion ?? readDevinClientVersion();
  let response;
  try {
    response = await fetchImpl(`${apiOrigin}/exa.seat_management_pb.SeatManagementService/GetUserStatus`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'connect-protocol-version': '1',
      },
      body: JSON.stringify({ metadata: {
        apiKey,
        ideName: 'devin',
        ideVersion: version,
        extensionVersion: version,
        locale: 'en',
      } }),
    });
  } catch (error) {
    throw new Error(error?.name === 'TimeoutError' ? 'Devin 额度查询超时，请检查网络。' : '无法连接 Devin 服务，请检查网络。');
  }
  if (!response?.ok) {
    throw new Error(`无法查询 Devin 订阅额度（HTTP ${response?.status}），请检查登录状态。`);
  }
  let text;
  try {
    text = typeof response.text === 'function' ? await response.text() : JSON.stringify(await response.json());
    return JSON.parse(text);
  } catch {
    throw new Error('Devin 服务未返回有效 JSON。');
  }
}
