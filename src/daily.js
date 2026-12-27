// One HTML file per day: a Summary tab, then a tab for each ticket worked on.
// A day runs from 8 AM to 8 AM and is named after the date it starts on.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { esc, link } from './html.js';
import { mailEnabled, sendMail } from './mail.js';
import { progress } from './progress.js';
import { statePath, writeState } from './state.js';

const DAY_STARTS_AT = 8;
const RESULTS = { done: 'Ready to test', needs_info: 'Needs you', failed: 'Failed' };

const list = (items) => (items?.length ? `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : '');
const badge = (status) => `<span class="badge ${esc(status)}">${RESULTS[status]}</span>`;
const prText = ({ url }) => {
  const number = /\/pull\/(\d+)$/.exec(url)?.[1];
  return number ? `PR #${number}` : 'Create PR';
};
const prLinks = (e) => e.branches.map((b) => `<div>${b.url ? link(b.url, prText(b)) : 'No PR'} <small>${esc(b.repo)}</small></div>`).join('') || '–';

const row = (e, i) => `<tr>
<td>${link(e.ticketUrl, e.key)}</td>
<td><a href="#t${i}">${esc(e.title || e.key)}</a><small>${esc(e.brief)}</small></td>
<td>${badge(e.status)}</td><td>${prLinks(e)}</td></tr>`;

const panel = (e, i) => `<section id="t${i}" hidden>
<h2>${esc(e.title || e.key)}</h2>
<p>${badge(e.status)} ${link(e.ticketUrl, `${e.key} in Jira`)} <small>${esc(e.time)}</small></p>
<p>${esc(e.brief)}</p>
${e.changes?.length ? `<h3>Changes</h3>${list(e.changes)}` : ''}
${e.questions?.length ? `<h3>Questions for you</h3>${list(e.questions)}` : ''}
${e.branches.length ? `<h3>Pull requests</h3><ul>${e.branches.map((b) => `<li>${b.url ? link(b.url, prText(b)) : esc(b.note)} in ${esc(b.repo)}<br><code>${esc(b.branch)}</code></li>`).join('')}</ul>` : ''}
</section>`;

const counts = (entries) => Object.entries(RESULTS)
  .map(([status, label]) => [entries.filter((e) => e.status === status).length, label.toLowerCase()])
  .filter(([n]) => n).map(([n, label]) => `${n} ${label}`).join(', ');

export function render(date, entries) {
  const heading = period(date);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Jira work, ${heading}</title>
<style>
:root { color-scheme: light dark; --line: light-dark(#d9dce1, #3a3f47); --muted: light-dark(#5b6470, #a3abb6); --link: light-dark(#0b5cad, #7db7f5); }
body { font: 15px/1.5 system-ui, sans-serif; max-width: 960px; margin: 32px auto; padding: 0 20px; background: light-dark(#fff, #1c1f24); color: light-dark(#1d2127, #e6e8eb); }
h1 { font-size: 22px; margin: 0 0 16px } h2 { font-size: 18px } h3 { font-size: 14px; margin: 20px 0 4px }
a { color: var(--link) } ul { margin: 4px 0; padding-left: 20px } small { color: var(--muted) } td small { display: block } td div small { display: inline }
nav { display: flex; flex-wrap: wrap; gap: 4px; border-bottom: 1px solid var(--line); margin-bottom: 20px }
nav a { padding: 8px 14px; text-decoration: none; color: var(--muted); border-bottom: 2px solid transparent; margin-bottom: -1px }
nav a[aria-current] { color: inherit; border-color: var(--link); font-weight: 600 }
table { width: 100%; border-collapse: collapse } th, td { text-align: left; vertical-align: top; padding: 10px 12px 10px 0; border-bottom: 1px solid var(--line) }
th { font-size: 13px; color: var(--muted) } td:first-child, td:last-child, .badge { white-space: nowrap }
.badge { font-size: 13px; font-weight: 600 } .done { color: light-dark(#1a7040, #6fd39a) } .needs_info { color: light-dark(#8a5a00, #f0bd5e) } .failed { color: light-dark(#b3261e, #ff9a92) }
</style></head><body>
<h1>${heading}</h1>
<nav><a href="#summary">Summary</a>${entries.map((e, i) => `<a href="#t${i}">${esc(e.key)}</a>`).join('')}</nav>
<section id="summary"><p>${counts(entries)}</p>
<table><thead><tr><th>Ticket</th><th>What was done</th><th>Result</th><th>PR</th></tr></thead><tbody>${entries.map(row).join('')}</tbody></table></section>
${entries.map(panel).join('\n')}
<script>
function show() {
  const wanted = document.getElementById(location.hash.slice(1)) || document.getElementById('summary');
  for (const s of document.querySelectorAll('section')) s.hidden = s !== wanted;
  for (const a of document.querySelectorAll('nav a')) a.toggleAttribute('aria-current', a.hash === '#' + wanted.id);
  scrollTo(0, 0);
}
addEventListener('hashchange', show); show();
</script></body></html>
`;
}

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const shortDate = (date) => `${date.getDate()} ${date.toLocaleDateString('en-GB', { month: 'short' })}`;
const clock = (date) => `${shortDate(date)}, ${pad(date.getHours())}:${pad(date.getMinutes())}`;
const addDays = (date, n) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
const period = (date) => `${shortDate(date)}, ${DAY_STARTS_AT} AM to ${shortDate(addDays(date, 1))}, ${DAY_STARTS_AT} AM`;
// The date of the report that a moment belongs to: before 8 AM, still the day before.
const reportDate = (now) => addDays(now, now.getHours() < DAY_STARTS_AT ? -1 : 0);
const fileName = (date) => `${dayOf(date)}-${date.toLocaleDateString('en-GB', { weekday: 'long' })}.html`;
const historyFile = (date) => statePath('history', `${dayOf(date)}.json`);

function loadEntries(date) {
  try {
    return JSON.parse(readFileSync(historyFile(date), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

// Adds one finished ticket to the day's file and returns the file's path.
export function recordWork(entry, now = new Date()) {
  const date = reportDate(now);
  // A retry replaces earlier attempts that produced nothing.
  const entries = loadEntries(date).filter((e) => e.key !== entry.key || e.branches.length);
  entries.push({ ...entry, time: clock(now) });
  writeState(historyFile(date), JSON.stringify(entries));

  const dir = process.env.REPORTS_DIR || join(homedir(), 'Documents', 'Jira Reports');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, fileName(date));
  writeFileSync(`${file}.tmp`, render(date, entries), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
  return file;
}

// Mail apps run no scripts, so tabs cannot work there: everything is laid out in one page.
export function renderEmail(date, entries, { working, waiting }, origin) {
  const cell = 'style="padding:10px 12px 10px 0;border-bottom:1px solid #d9dce1;vertical-align:top;text-align:left"';
  const rows = entries.map((e) => `<tr><td ${cell}>${link(e.ticketUrl, e.key)}</td>
<td ${cell}><b>${esc(e.title || e.key)}</b><br>${esc(e.brief)}${list(e.changes)}${e.questions?.length ? `<b>Questions for you</b>${list(e.questions)}` : ''}</td>
<td ${cell}><b>${RESULTS[e.status]}</b></td><td ${cell}>${prLinks(e)}</td></tr>`).join('');
  const tickets = (heading, items) => (items.length ? `<h3>${heading}</h3><ul>${items.map((t) => `<li>${link(`${origin}/browse/${t.key}`, t.key)} ${esc(t.title)}${t.since ? ` (started ${clock(new Date(t.since))})` : ''}</li>`).join('')}</ul>` : '');
  return `<div style="font:15px/1.5 Segoe UI,sans-serif;max-width:900px"><h2>${period(date)}</h2>${entries.length
    ? `<table style="border-collapse:collapse;width:100%"><tr><th ${cell}>Ticket</th><th ${cell}>What was done</th><th ${cell}>Result</th><th ${cell}>PR</th></tr>${rows}</table>`
    : `<p>${working.length ? 'No ticket was finished in this time.' : 'No work was done in this time.'}</p>`}
${tickets('Working on now', working)}${tickets('Waiting', waiting)}
${entries.length ? '<p>The attached file has the finished tickets, with a tab for each.</p>' : ''}</div>`;
}

// Emails the report for the day starting on a date (YYYY-MM-DD), by default the last finished one.
export async function emailDaily(day, origin) {
  if (!mailEnabled()) throw new Error('Email is not set up. Fill in the GMAIL_ settings in .env.');
  let date = addDays(reportDate(new Date()), -1);
  if (day) {
    const [y, m, d] = (/^(\d{4})-(\d\d)-(\d\d)$/.exec(day) ?? []).slice(1).map(Number);
    date = new Date(y, m - 1, d);
    if (!y || dayOf(date) !== day) throw new Error(`"${day}" is not a date like 2026-01-31.`);
  }
  const entries = loadEntries(date);
  // What is happening now says nothing about an older day.
  const now = day ? { working: [], waiting: [] } : progress();
  const summary = [
    counts(entries) || (now.working.length ? 'none finished' : 'no work done'),
    now.working.length && `${now.working.length} in progress`,
    now.waiting.length && `${now.waiting.length} waiting`,
  ].filter(Boolean).join(', ');
  const subject = `Jira work: ${summary} (${period(date)})`;
  await sendMail(subject, renderEmail(date, entries, now, origin), entries.length ? [{ name: fileName(date), content: render(date, entries) }] : []);
  return subject;
}
