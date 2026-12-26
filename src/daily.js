// One HTML file per day: a Summary tab, then a tab for each ticket worked on.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { statePath, writeState } from './state.js';

const RESULTS = { done: 'Ready to test', needs_info: 'Needs you', failed: 'Failed' };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const link = (url, text) => (/^https?:\/\//.test(url ?? '') ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>` : esc(text));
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

export function render(date, entries) {
  const heading = date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const counts = Object.entries(RESULTS)
    .map(([status, label]) => [entries.filter((e) => e.status === status).length, label.toLowerCase()])
    .filter(([n]) => n).map(([n, label]) => `${n} ${label}`).join(', ');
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
<section id="summary"><p>${counts}</p>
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

// Adds one finished ticket to the day's file and returns the file's path.
export function recordWork(entry, date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const history = statePath('history', `${day}.json`);
  let entries = [];
  try { entries = JSON.parse(readFileSync(history, 'utf8')); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  // A retry replaces earlier attempts that produced nothing.
  entries = entries.filter((e) => e.key !== entry.key || e.branches.length);
  entries.push({ ...entry, time: `${pad(date.getHours())}:${pad(date.getMinutes())}` });
  writeState(history, JSON.stringify(entries));

  const dir = process.env.REPORTS_DIR || join(homedir(), 'Documents', 'Jira Reports');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${day}-${date.toLocaleDateString('en-GB', { weekday: 'long' })}.html`);
  writeFileSync(`${file}.tmp`, render(date, entries), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
  return file;
}
