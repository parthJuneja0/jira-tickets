// Finds tickets newly assigned to me since the last check and shows a desktop alert.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MAX_ALERTS = 5;

const stateDir = () => join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'jira-tickets');

function loadState() {
  try {
    return JSON.parse(readFileSync(join(stateDir(), 'state.json'), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
}

function saveState(state) {
  mkdirSync(stateDir(), { recursive: true });
  const file = join(stateDir(), 'state.json');
  writeFileSync(`${file}.tmp`, JSON.stringify(state));
  renameSync(`${file}.tmp`, file);
}

function notify(title, body) {
  // Notification bodies accept markup, and ticket text is written by others.
  const safe = body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  execFileSync('notify-send', ['--app-name=Jira', '--icon=dialog-information', '--', title, safe], { timeout: 10_000 });
}

export async function check(jira, clean) {
  const state = loadState();
  let issues;
  try {
    await jira.me();
    issues = await jira.search('assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC');
  } catch (err) {
    // An expired token would otherwise stop alerts silently. Say so once.
    if ([401, 403].includes(err.status) && !state.signInAlerted) {
      notify('Jira alerts have stopped', 'Jira refused the sign-in. Your API token may have expired.');
      saveState({ ...state, signInAlerted: true });
    }
    throw err;
  }

  // First run: remember what is already assigned instead of alerting for all of it.
  const known = state.known && new Set(state.known);
  const fresh = known ? issues.filter((i) => !known.has(i.key)) : [];

  for (const { key, fields } of fresh.slice(0, MAX_ALERTS)) {
    notify(`New Jira ticket: ${key}`, `${clean(fields.summary)}\n${jira.origin}/browse/${key}`);
  }
  if (fresh.length > MAX_ALERTS) {
    notify(`${fresh.length - MAX_ALERTS} more new Jira tickets`, 'Run "npm run jira -- list" to see them.');
  }
  // Saved last, so a failed alert is retried. Tickets that leave my open list are
  // forgotten, so I am alerted again if one is reassigned to me or reopened.
  saveState({ known: issues.map((i) => i.key) });
  return { first: !known, total: issues.length, fresh };
}
