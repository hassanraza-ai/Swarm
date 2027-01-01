import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

interface ProcessOptions {
  cwd?: string;
  input?: string;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  inheritProcessGroup?: boolean;
  captureStdout?: boolean;
  onStdout?: (text: string) => void;
}

export function isolatedEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(?:SWARM_|DATABASE_URL$|GH_TOKEN$|GITHUB_TOKEN$|GH_ENTERPRISE_TOKEN$|GITHUB_ENTERPRISE_TOKEN$)/i.test(name)));
}

export function execute(executable: string, args: string[], options: ProcessOptions = {}) {
  options.signal?.throwIfAborted();
  if (process.platform === 'win32' && ['npm', 'npx'].includes(executable)) {
    const cli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', executable + '-cli.js');
    if (!existsSync(cli)) throw new Error('Use node and a script path for this npm installation on Windows');
    args = [cli, ...args];
    executable = process.execPath;
  }
  return new Promise<{ stdout: string; stderr: string; code: number }>((resolve, reject) => {
    const windows = process.platform === 'win32';
    const detached = !windows && !options.inheritProcessGroup;
    const child = spawn(executable, args, {
      cwd: options.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: options.env,
      detached, windowsHide: true,
    });
    let stdout = '', stderr = '';
    let escalation: NodeJS.Timeout | undefined;
    const stop = () => {
      if (!child.pid) return;
      const pid = child.pid;
      if (windows) {
        const killer = spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        killer.on('error', () => child.kill());
      } else {
        try { process.kill(detached ? -pid : pid, 'SIGTERM'); } catch { /* Process already exited. */ }
        escalation = setTimeout(() => {
          try { process.kill(detached ? -pid : pid, 'SIGKILL'); } catch { /* Process already exited. */ }
        }, 2000);
      }
    };
    const abort = () => stop();
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) stop();
    child.stdin.on('error', () => { /* Some commands close stdin without reading it. */ });
    child.stdin.end(options.input);
    child.stdout.setEncoding('utf8').on('data', chunk => {
      if (options.captureStdout !== false) stdout = (stdout + chunk).slice(-2_000_000);
      options.onStdout?.(chunk);
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    child.once('error', reject);
    child.once('close', code => {
      options.signal?.removeEventListener('abort', abort);
      if (escalation && !options.signal?.aborted) clearTimeout(escalation);
      if (options.signal?.aborted) reject(options.signal.reason);
      else resolve({ stdout, stderr, code: code ?? 1 });
    });
  });
}

// Failure text travels to the coordinator, package exports and history.
// Arbitrary command output can contain source, prompts or credentials in
// formats a token pattern cannot predict. Keep only the operation and code.
export function commandError(label: string, result: { code: number }) {
  return new Error(label + ' failed (exit ' + result.code + ')');
}

export async function checked(executable: string, args: string[], label: string, options: ProcessOptions = {}) {
  const result = await execute(executable, args, options).catch((error: NodeJS.ErrnoException) => {
    options.signal?.throwIfAborted();
    const hint = error.code === 'ENOENT' ? ' Check the installation and working directory.'
      : error.code === 'EACCES' ? ' Check executable permissions.' : '';
    throw new Error(label + ' could not start.' + hint);
  });
  if (result.code !== 0) throw commandError(label, result);
  return result.stdout.trim();
}
