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
      saveState({ ...state, signInAlerted: true });
      await notify('Jira alerts have stopped', 'Jira refused the sign-in. Your API token may have expired.');
    }
    throw err;
  }

  // First run: remember what is already assigned instead of alerting for all of it.
  const known = state.known && new Set(state.known);
  const fresh = known ? issues.filter((i) => !known.has(i.key)) : [];

  // The worker service watches this folder and starts when a file appears.
  if (process.env.AUTO_WORK === 'true') {
    for (const { key, fields } of fresh) writeState(statePath('queue', key), clean(fields.summary));
  }
  // Saved before alerting, so a slow or failed alert cannot queue a ticket twice.
  // Tickets that leave my open list are forgotten, so they count as new if they return.
  saveState({ known: issues.map((i) => i.key) });

  for (const { key, fields } of fresh.slice(0, MAX_ALERTS)) {
    await notify(`New Jira ticket: ${key}`, clean(fields.summary), [{ label: 'Open ticket', url: `${jira.origin}/browse/${key}` }]);
  }
  if (fresh.length > MAX_ALERTS) {
    await notify(`${fresh.length - MAX_ALERTS} more new Jira tickets`, fresh.slice(MAX_ALERTS).map((i) => i.key).join(', '));
  }
  return { first: !known, total: issues.length, fresh };
}
