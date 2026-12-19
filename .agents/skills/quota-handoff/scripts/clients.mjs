import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const timeout = 20_000;

function codexCommand() {
  const runtime = process.env.CODEX_APP_RUNTIME_CLI_PATH;
  if (runtime && isAbsolute(runtime) && existsSync(runtime)) return [runtime];
  // Windows npm installs a .cmd shim. Launch its JS entry directly without a shell.
  if (process.platform === 'win32') {
    for (const dir of process.env.PATH.split(delimiter).filter(isAbsolute)) {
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
    const timer = setTimeout(() => {
      reject(new Error('Codex 额度查询超时，请检查网络。'));
      child.kill();
    }, timeout);
    const fail = () => reject(new Error('无法查询 Codex 订阅额度，请检查 CLI、ChatGPT 登录与网络。'));
    const send = message => child.stdin.write(JSON.stringify(message) + '\n');
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.on('close', () => {
      clearTimeout(timer);
      fail(); // Has no effect if the reply already settled the promise.
    });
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
        resolve(reply.result);
      }
      lines.close();
      child.stdin.end();
    });
    send({ id: 1, method: 'initialize', params: {
      clientInfo: { name: 'agent_workflow', version: '1.0.0' },
    } });
  });
}
