// Which tickets Claude is working on right now, and which are waiting.
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { statePath, writeState } from './state.js';

const isKey = (name) => /^[A-Z][A-Z0-9_]*-\d+$/.test(name);
const commandOf = (pid) => { try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8'); } catch { return ''; } };

function keysIn(folder) {
  mkdirSync(statePath(folder), { recursive: true });
  return readdirSync(statePath(folder)).filter(isKey).sort();
}

export const queued = () => keysIn('queue');

export function startWorking(key, title) {
  const { pid } = process;
  writeState(statePath('working', key), JSON.stringify({ title, pid, command: commandOf(pid), since: Date.now() }));
}

export function finishWorking(key) {
  for (const folder of ['working', 'queue']) rmSync(statePath(folder, key), { force: true });
}

export function progress() {
  const working = keysIn('working').flatMap((key) => {
    try {
      const { title, pid, command, since } = JSON.parse(readFileSync(statePath('working', key), 'utf8'));
      // A job that was cut short leaves its file behind, so check that it is really running.
      return command && commandOf(pid) === command ? [{ key, title, since }] : [];
    } catch (err) {
      if (err.code === 'ENOENT') return []; // finished a moment ago
      throw err;
    }
  });
  const waiting = queued().filter((key) => !working.some((w) => w.key === key)).map((key) => {
    // The file holds the ticket's title.
    try { return { key, title: readFileSync(statePath('queue', key), 'utf8') }; } catch { return { key, title: '' }; }
  });
  return { working, waiting };
}
