// Finds tickets newly assigned to me since the last check and shows a desktop alert.
import { notify } from './notify.js';
import { loadState, saveState, statePath, writeState } from './state.js';

const MAX_ALERTS = 5;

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
    notify(`New Jira ticket: ${key}`, clean(fields.summary), [{ label: 'Open ticket', url: `${jira.origin}/browse/${key}` }]);
  }
  if (fresh.length > MAX_ALERTS) {
    notify(`${fresh.length - MAX_ALERTS} more new Jira tickets`, 'Run "npm run jira -- list" to see them.');
  }
  // The worker service watches this folder and starts when a file appears.
  if (process.env.AUTO_WORK === 'true') {
    for (const { key } of fresh) writeState(statePath('queue', key), '');
  }
  // Saved last, so a failed alert is retried. Tickets that leave my open list are
  // forgotten, so I am alerted again if one is reassigned to me or reopened.
  saveState({ known: issues.map((i) => i.key) });
  return { first: !known, total: issues.length, fresh };
}
