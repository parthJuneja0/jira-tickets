// Real git repos and the real sandbox, with a fake Jira and a fake Claude.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { recordWork } from '../src/daily.js';
import { progress } from '../src/progress.js';
import { workQueue, workTicket } from '../src/work.js';

const clean = (s) => s;
let dir, repos, state;
const jira = {
  origin: 'http://jira',
  issue: async () => ({ fields: { summary: 'Broken', issuetype: { name: 'Bug' }, description: 'It broke' } }),
  comments: async () => ({ comments: [] }),
};
const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const daily = () => { const [file, ...more] = readdirSync(join(dir, 'daily')); assert.equal(more.length, 0); return [file, readFileSync(join(dir, 'daily', file), 'utf8')]; };
const alerts = () => (existsSync(join(dir, 'alerts')) ? readFileSync(join(dir, 'alerts'), 'utf8') : '');
const script = (file, text) => { writeFileSync(file, text); chmodSync(file, 0o755); };

function fakeClaude(status, commands) {
  const result = { status, summary: 'Why', brief: 'It was <b>broken</b>', changes: ['Fixed it'], branch_slug: 'Fix it; now', commit_message: 'fix it', checks: 'none', how_to_test: 'look', questions: ['Which one?'] };
  script(process.env.CLAUDE_BIN, `#!/bin/sh\nset -e\n${commands}\ncat <<'X'\n${JSON.stringify({ structured_output: result })}\nX\n`);
}

function makeRepo(path) {
  const origin = join(dir, 'origins', path.replace('/', '_'));
  mkdirSync(origin, { recursive: true });
  git(origin, 'init', '-q', '-b', 'main');
  writeFileSync(join(origin, 'a.txt'), 'old\n');
  writeFileSync(join(origin, '.gitignore'), 'shared\n.env\n');
  git(origin, 'add', '.');
  git(origin, 'commit', '-qm', 'one');
  execFileSync('git', ['clone', '-q', origin, join(repos, path)]);
  // Looks like GitHub, but goes to the local folder
  const url = `git@github.com:acme/${path.replace('/', '_')}.git`;
  git(join(repos, path), 'config', 'remote.origin.url', url);
  git(join(repos, path), 'config', `url.${origin}.insteadOf`, url);
  // Pushed after the clone: the fix must start from this, not from the stale copy.
  writeFileSync(join(origin, 'latest.txt'), 'latest\n');
  git(origin, 'add', '.');
  git(origin, 'commit', '-qm', 'two');
}

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'jira-work-'));
  repos = join(dir, 'repos');
  state = join(dir, 'state', 'jira-tickets');
  mkdirSync(repos);
  Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'), XDG_STATE_HOME: join(dir, 'state'), CLAUDE_BIN: join(dir, 'claude'),
    REPOS_DIR: repos, REPORTS_DIR: join(dir, 'daily'), BASE_BRANCH: 'release, main', PATH: `${dir}:${process.env.PATH}`, SECRET_TOKEN: 'leak', CLAUDE_CODE_OAUTH_TOKEN: 'claude-token',
  });
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, '[user]\nname = T\nemail = t@example.com\n');
  script(join(dir, 'notify-send'), `#!/bin/sh\necho "$@" >> "${dir}/alerts"\n`);
  makeRepo('app');
  makeRepo('app/shared');
  makeRepo('other');
  // An old record of a branch that no longer exists on the remote
  git(join(repos, 'app/shared'), 'update-ref', 'refs/remotes/origin/release', 'HEAD');
  // Work in progress that must survive
  writeFileSync(join(repos, 'app/a.txt'), 'my unfinished work\n');
  writeFileSync(join(repos, 'app/.env'), 'SECRET=1\n');
});
beforeEach(() => { delete process.env.OPEN_PR; rmSync(join(dir, 'alerts'), { force: true }); });
after(() => rmSync(dir, { recursive: true, force: true }));

test('commits each changed repo to a new branch from the latest base, leaving my checkout alone', async () => {
  fakeClaude('done', 'test -f ticket/ticket.json; echo new > app/a.txt; echo new > app/shared/a.txt');
  await workTicket(jira, 'ABC-1', clean);
  for (const repo of ['app', 'app/shared']) {
    const branch = 'fix/ABC-1-fix-it-now';
    assert.equal(git(join(repos, repo), 'show', `${branch}:a.txt`), 'new');
    assert.equal(git(join(repos, repo), 'show', `${branch}:latest.txt`), 'latest');
    assert.equal(git(join(repos, repo), 'show', '--name-only', '--format=%s', branch), 'ABC-1: fix it\n\na.txt');
    assert.equal(git(join(repos, repo), 'branch', '--show-current'), 'main');
    assert.equal(git(join(repos, repo), 'worktree', 'list').split('\n').length, 1);
  }
  assert.equal(git(join(repos, 'other'), 'branch', '--list', 'fix/*'), '');
  assert.equal(readFileSync(join(repos, 'app/a.txt'), 'utf8'), 'my unfinished work\n');
  assert.match(alerts(), /ABC-1 is ready to test[\s\S]*app: Local only[\s\S]*Today's report: .*\.html/);
  assert.match(readFileSync(join(state, 'reports/ABC-1.md'), 'utf8'), /git switch fix\/ABC-1-fix-it-now/);
});

test('a second run does not overwrite the first branch', async () => {
  fakeClaude('done', 'echo newer > app/a.txt');
  await workTicket(jira, 'ABC-1', clean);
  assert.equal(git(join(repos, 'app'), 'show', 'fix/ABC-1-fix-it-now:a.txt'), 'new');
  assert.equal(git(join(repos, 'app'), 'show', 'fix/ABC-1-fix-it-now-2:a.txt'), 'newer');
});

test('an unclear ticket creates no branch, even if files were changed', async () => {
  fakeClaude('needs_info', 'echo x > app/a.txt');
  await workTicket(jira, 'ABC-2', clean);
  assert.equal(git(join(repos, 'app'), 'branch', '--list', 'fix/ABC-2*'), '');
  assert.match(alerts(), /ABC-2 needs you/);
  assert.match(readFileSync(join(state, 'reports/ABC-2.md'), 'utf8'), /Which one\?/);
});

test('the sandbox hides secrets and blocks writes outside the workspace', async () => {
  fakeClaude('done', `{
    ls -A "$HOME"; cat "$HOME/.ssh/"* "${repos}/app/.env"; echo "env:$SECRET_TOKEN"; echo "signin:$CLAUDE_CODE_OAUTH_TOKEN"
    touch "${repos}/app/.git/hacked" /usr/hacked && echo WROTE
  } > app/seen.txt 2>/dev/null || true`);
  await workTicket(jira, 'ABC-3', clean);
  const seen = git(join(repos, 'app'), 'show', 'fix/ABC-3-fix-it-now:seen.txt');
  assert.match(seen, /signin:claude-token/);
  assert.ok(!/\.ssh|SECRET|leak|WROTE/.test(seen), seen);
  assert.ok(!existsSync(join(repos, 'app/.git/hacked')));
});

test('a failed job alerts, cleans up and does not block the queue', async () => {
  mkdirSync(join(state, 'queue'), { recursive: true });
  for (const key of ['ABC-4', 'ABC-5']) writeFileSync(join(state, 'queue', key), '');
  script(process.env.CLAUDE_BIN, '#!/bin/sh\nexit 1\n');
  await workQueue(jira, clean);
  assert.match(alerts(), /ABC-4 could not be worked on[\s\S]*ABC-5 could not be worked on/);
  assert.deepEqual(readdirSync(join(state, 'queue')), []);
  assert.deepEqual(readdirSync(join(state, 'jobs')), []);
});

const remoteBranch = (repo, name) => git(join(dir, 'origins', repo), 'branch', '--list', name);

test('OPEN_PR pushes the branch, opens a pull request and links to it', async () => {
  process.env.OPEN_PR = 'true';
  script(join(dir, 'gh'), `#!/bin/sh\n/usr/bin/git rev-parse --git-dir >/dev/null || exit 1\nprintf '%s\\n' "$@" > "${dir}/gh-args"\necho https://github.com/acme/app/pull/7\n`);
  fakeClaude('done', 'echo pr > app/a.txt');
  await workTicket(jira, 'ABC-6', clean);
  assert.match(remoteBranch('app', 'fix/ABC-6*'), /fix\/ABC-6-fix-it-now/);
  assert.match(readFileSync(join(dir, 'gh-args'), 'utf8'), /--repo\nacme\/app\n--base\nmain\n--head\nfix\/ABC-6-fix-it-now\n/);
  assert.match(daily()[1], /href="https:\/\/github\.com\/acme\/app\/pull\/7"[^>]*>PR #7</);
});

test('without gh signed in, the alert links to a filled-in pull request page', async () => {
  process.env.OPEN_PR = 'true';
  script(join(dir, 'gh'), '#!/bin/sh\nexit 4\n');
  fakeClaude('done', 'echo pr2 > app/a.txt');
  await workTicket(jira, 'ABC-7', clean);
  assert.match(remoteBranch('app', 'fix/ABC-7*'), /ABC-7/);
  assert.match(daily()[1], /compare\/main\.\.\.fix\/ABC-7-fix-it-now\?expand=1&#38;title=ABC-7[^>]*>Create PR</);
});

test('a branch that changes workflows is not pushed', async () => {
  process.env.OPEN_PR = 'true';
  fakeClaude('done', 'mkdir -p app/.github/workflows; echo x > app/.github/workflows/x.yml');
  await workTicket(jira, 'ABC-8', clean);
  assert.equal(remoteBranch('app', 'fix/ABC-8*'), '');
  assert.match(alerts(), /Not pushed: it changes \.github/);
});

test('the daily report has one file per day, a tab per ticket, and escapes ticket text', () => {
  const [file, html] = daily();
  assert.match(file, /^\d{4}-\d\d-\d\d-[A-Z][a-z]+day\.html$/);
  for (const key of ['Summary', 'ABC-1', 'ABC-2', 'ABC-4', 'ABC-8']) assert.match(html, new RegExp(`<nav>.*>${key}</a>`));
  assert.match(html, /Which one\?/);
  assert.ok(!html.includes('<b>broken'));
});

test('a report runs from 8 AM to 8 AM', () => {
  const old = process.env.REPORTS_DIR;
  process.env.REPORTS_DIR = join(dir, 'edges');
  try {
    const at = (...time) => recordWork({ key: 'ABC-1', status: 'done', branches: [{ repo: 'app', branch: 'b' }] }, new Date(2026, 0, ...time)).split('/').pop();
    assert.equal(at(30, 8, 0), '2026-01-30-Friday.html');
    assert.equal(at(31, 7, 59), '2026-01-30-Friday.html');
    assert.equal(at(31, 8, 0), '2026-01-31-Saturday.html');
    assert.equal(at(1, 2, 0), '2025-12-31-Wednesday.html');
  } finally {
    process.env.REPORTS_DIR = old;
  }
});

test('a ticket shows as being worked on only while it is', async () => {
  mkdirSync(join(state, 'queue'), { recursive: true });
  writeFileSync(join(state, 'queue/ABC-30'), 'Broken');
  let during;
  const watched = { ...jira, comments: async () => ({ comments: [] }), issue: async () => {
    setImmediate(() => { during = progress(); });
    return jira.issue();
  } };
  fakeClaude('needs_info', '');
  await workQueue(watched, clean);
  assert.deepEqual(during.working.map((w) => [w.key, w.title]), [['ABC-30', 'Broken']]);
  assert.deepEqual(during.waiting, []);
  assert.deepEqual(progress(), { working: [], waiting: [] });
});

test('a successful retry replaces the failed attempt', async () => {
  fakeClaude('done', 'echo retry > app/a.txt');
  await workTicket(jira, 'ABC-4', clean);
  assert.equal(daily()[1].match(/<nav>.*<\/nav>/)[0].split('>ABC-4<').length - 1, 1);
});

test('a job stopped halfway stays queued and is finished next time', async () => {
  writeFileSync(join(state, 'queue', 'ABC-9'), '');
  fakeClaude('done', 'echo started > app/started; sleep 30');
  const code = `import { workQueue } from ${JSON.stringify(new URL('../src/work.js', import.meta.url).href)};
    await workQueue({ origin: 'http://jira', comments: async () => ({ comments: [] }),
      issue: async () => ({ fields: { summary: 'x', issuetype: { name: 'Bug' } } }) }, (s) => s);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' });
  const closed = new Promise((r) => { child.on('close', r); });
  for (let i = 0; i < 100 && !existsSync(join(state, 'jobs/ABC-9/app/started')); i += 1) await new Promise((r) => { setTimeout(r, 100); });
  child.kill();
  await closed;
  assert.deepEqual(readdirSync(join(state, 'queue')), ['ABC-9']);

  fakeClaude('done', 'echo finished > app/a.txt');
  await workQueue(jira, clean);
  assert.equal(git(join(repos, 'app'), 'show', 'fix/ABC-9-fix-it-now:a.txt'), 'finished');
  assert.deepEqual(readdirSync(join(state, 'queue')), []);
});
