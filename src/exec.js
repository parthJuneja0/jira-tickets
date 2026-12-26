import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function run(command, args, cwd) {
  const { stdout } = await exec(command, args, {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 180_000,
  });
  return stdout.trim();
}

export const git = (dir, ...args) => run('git', ['-C', dir, ...args]);
