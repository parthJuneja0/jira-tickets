#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { check } from './check.js';
import { emailDaily } from './daily.js';
import { doctor } from './doctor.js';
import { Jira, assertKey } from './jira.js';
import { loadState, saveState } from './state.js';
import { workQueue, workTicket } from './work.js';

const HELP = `Read (never changes anything)
  list [--all]                 Open tickets assigned to you (--all includes done)
  show <KEY>                   One ticket, with its latest comments
  search "<JQL>" [--limit 50]  Any tickets you can see
  check                        Desktop alert for tickets newly assigned to you
  mock <KEY>                   Pretend one of your open tickets was just assigned to you
  work <KEY>                   Have Claude fix a ticket on a new local branch now
  work --queued                Same, for every ticket waiting in the queue
  daily-email [YYYY-MM-DD]     Email the report for the 24 hours from 8 AM that day
                               (the last finished 24 hours if no date is given)
  doctor                       Check that everything the project needs is working
  Add --json to list, show or search for machine-readable output.

Edit (shows the change, then you type the ticket key to confirm)
  assign <KEY> <name or email>
  describe <KEY>               Edit the description in $EDITOR
  comment <KEY> "<text>"
  move <KEY> "<status>"

Example: npm run jira -- show ABC-123`;

// Ticket text is written by other people: drop control characters so it cannot
// send escape sequences to the terminal.
const clean = (s) => String(s ?? '').replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
const print = (s = '') => console.log(clean(s));

function connect() {
  const envFile = fileURLToPath(new URL('../.env', import.meta.url));
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const { JIRA_BASE_URL: baseUrl, JIRA_EMAIL: email, JIRA_API_TOKEN: token } = process.env;
  if (!baseUrl || !email || !token) {
    throw new Error('Missing Jira settings. Copy .env.example to .env and fill in all three values.');
  }
  return new Jira({ baseUrl, email, token });
}

function requireTerminal() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('Edits must be run by a person in an interactive terminal. Nothing was changed.');
  }
}

async function confirmEdit(key, change) {
  requireTerminal();
  print(`\nAbout to change ${key}:\n${change}\n`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // Ctrl+D closes the prompt without an answer; treat that as "no".
  const closed = new Promise((resolve) => rl.once('close', () => resolve('')));
  const answer = await Promise.race([rl.question(`Type ${key} to confirm: `), closed]);
  rl.close();
  if (answer.trim().toUpperCase() !== key) throw new Error('Cancelled. Nothing was changed.');
}

function editText(text) {
  const dir = mkdtempSync(join(tmpdir(), 'jira-'));
  const file = join(dir, 'description.txt');
  try {
    writeFileSync(file, text, { mode: 0o600 });
    const editor = process.env.VISUAL || process.env.EDITOR || 'nano';
    const run = spawnSync(`${editor} "${file}"`, { shell: true, stdio: 'inherit' });
    if (run.status !== 0) throw new Error(`Editor "${editor}" failed. Nothing was changed.`);
    return readFileSync(file, 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function printList(issues) {
  if (!issues.length) return print('No tickets found.');
  for (const { key, fields: f } of issues) {
    print(`${key.padEnd(9)} ${f.status.name.padEnd(18)} ${(f.priority?.name ?? '-').padEnd(8)} ${f.summary}`);
  }
  print(`\n${issues.length} ticket(s)`);
}

function printIssue(jira, issue, { comments, total }) {
  const f = issue.fields;
  print(`${issue.key}  ${f.summary}`);
  print(`${jira.origin}/browse/${issue.key}\n`);
  print(`Type:      ${f.issuetype.name}`);
  print(`Status:    ${f.status.name}`);
  print(`Priority:  ${f.priority?.name ?? '-'}`);
  print(`Assignee:  ${f.assignee?.displayName ?? 'Unassigned'}`);
  print(`Reporter:  ${f.reporter?.displayName ?? '-'}`);
  print(`Updated:   ${f.updated}`);
  if (f.labels?.length) print(`Labels:    ${f.labels.join(', ')}`);
  if (f.attachment?.length) print(`Files:     ${f.attachment.map((a) => a.filename).join(', ')}`);
  print(`\n${f.description || '(no description)'}`);
  if (total) print(`\n--- Comments (latest ${comments.length} of ${total}) ---`);
  for (const c of comments) print(`\n${c.author?.displayName ?? 'Unknown'}, ${c.created}\n${c.body}`);
}

const commands = {
  async list(jira, [], opts) {
    // Jira can answer a badly authenticated search with an empty list, so
    // check the sign-in first rather than report "no tickets".
    await jira.me();
    const open = opts.all ? '' : ' AND statusCategory != Done';
    const issues = await jira.search(`assignee = currentUser()${open} ORDER BY updated DESC`);
    opts.json ? console.log(JSON.stringify(issues, null, 2)) : printList(issues);
  },

  async search(jira, [jql], opts) {
    if (!jql) throw new Error('Usage: search "project = ABC AND status = \'To Do\'"');
    const limit = Number(opts.limit);
    if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive whole number.');
    await jira.me();
    const issues = await jira.search(jql, limit);
    opts.json ? console.log(JSON.stringify(issues, null, 2)) : printList(issues);
  },

  async show(jira, [rawKey], opts) {
    const key = assertKey(rawKey);
    const [issue, comments] = await Promise.all([jira.issue(key), jira.comments(key)]);
    opts.json ? console.log(JSON.stringify({ ...issue, ...comments }, null, 2)) : printIssue(jira, issue, comments);
  },

  async check(jira) {
    const { first, total, fresh } = await check(jira, clean);
    if (first) print(`Remembered ${total} open ticket(s). You will be alerted about new ones.`);
    else print(fresh.length ? `New: ${fresh.map((i) => i.key).join(', ')}` : `Nothing new (${total} open).`);
  },

  async 'daily-email'(jira, [day]) {
    print(`Sent: ${await emailDaily(day, jira.origin)}`);
  },

  async doctor(jira) {
    if (!(await doctor(jira, print))) process.exitCode = 1;
  },

  async mock(jira, [rawKey]) {
    const key = assertKey(rawKey);
    const state = loadState();
    if (!state.known?.includes(key)) throw new Error(`${key} is not one of your remembered open tickets.`);
    saveState({ ...state, known: state.known.filter((k) => k !== key) });
    await commands.check(jira);
  },

  async work(jira, [rawKey], opts) {
    if (opts.queued) await workQueue(jira, clean);
    else await workTicket(jira, assertKey(rawKey), clean);
  },

  async assign(jira, [rawKey, ...who]) {
    const key = assertKey(rawKey);
    const query = who.join(' ');
    if (!query) throw new Error('Usage: assign ABC-123 <name or email>');
    const [issue, users] = await Promise.all([jira.issue(key), jira.assignableUsers(key, query)]);
    if (users.length !== 1) {
      const names = users.map((u) => `  ${u.displayName} ${u.emailAddress ?? ''}`).join('\n');
      throw new Error(users.length ? `"${query}" matches several people:\n${names}` : `Nobody assignable matches "${query}".`);
    }
    await confirmEdit(key, `Assignee: ${issue.fields.assignee?.displayName ?? 'Unassigned'} -> ${users[0].displayName}`);
    await jira.assign(key, users[0].accountId);
  },

  async describe(jira, [rawKey]) {
    const key = assertKey(rawKey);
    const before = await jira.issue(key);
    const old = before.fields.description ?? '';
    const next = editText(old);
    if (next.trim() === old.replace(/\r\n/g, '\n').trim()) {
      print('No changes made.');
      return false;
    }
    await confirmEdit(key, `New description:\n${next.trim() || '(empty)'}\n\nNote: complex formatting (panels, embeds, mentions) may change when saved.`);
    const now = await jira.issue(key);
    if ((now.fields.description ?? '') !== old) {
      throw new Error('Someone else changed the description while you were editing. Nothing was changed.');
    }
    await jira.setDescription(key, next.trim());
  },

  async comment(jira, [rawKey, ...words]) {
    const key = assertKey(rawKey);
    const text = words.join(' ').trim();
    if (!text) throw new Error('Usage: comment ABC-123 "text"');
    await confirmEdit(key, `New comment:\n${text}`);
    await jira.addComment(key, text);
  },

  async move(jira, [rawKey, ...words]) {
    const key = assertKey(rawKey);
    const target = words.join(' ').trim().toLowerCase();
    const [issue, transitions] = await Promise.all([jira.issue(key), jira.transitions(key)]);
    const matches = transitions.filter((t) => t.to.name.toLowerCase() === target);
    if (matches.length !== 1) {
      const names = transitions.map((t) => `  ${t.to.name}`).join('\n');
      throw new Error(`Pick one status this ticket can move to:\n${names || '  (none)'}`);
    }
    await confirmEdit(key, `Status: ${issue.fields.status.name} -> ${matches[0].to.name}`);
    await jira.transition(key, matches[0].id);
  },
};

const EDITS = new Set(['assign', 'describe', 'comment', 'move']);

try {
  const { values, positionals: [name, ...args] } = parseArgs({
    allowPositionals: true,
    options: {
      all: { type: 'boolean' },
      json: { type: 'boolean' },
      queued: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      limit: { type: 'string', default: '50' },
    },
  });
  if (!name || values.help) {
    print(HELP);
  } else if (!Object.hasOwn(commands, name)) {
    throw new Error(`Unknown command "${name}".\n\n${HELP}`);
  } else {
    if (EDITS.has(name)) requireTerminal();
    const result = await commands[name](connect(), args, values);
    if (EDITS.has(name) && result !== false) print('Done.');
  }
} catch (err) {
  console.error(clean(err.cause?.message ? `${err.message}: ${err.cause.message}` : err.message));
  process.exitCode = 1;
}
