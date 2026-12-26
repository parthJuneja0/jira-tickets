import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const statePath = (...parts) =>
  join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'jira-tickets', ...parts);

export function writeState(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

export function loadState() {
  try {
    return JSON.parse(readFileSync(statePath('state.json'), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
}

export const saveState = (state) => writeState(statePath('state.json'), JSON.stringify(state));
