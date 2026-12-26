// Runs the real CLI against a fake Jira on localhost. Never contacts Jira.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const issue = (key) => ({
  key,
  fields: {
    summary: `Summary ${key}\u001b[31m`, status: { name: 'To Do' }, issuetype: { name: 'Bug' },
    priority: null, assignee: null, reporter: null, updated: '2026-01-01', description: 'Old text',
  },
});
let server, env, calls, signedIn, assigned, dir;

before(async () => {
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, 'http://x');
    calls.push({ method: req.method, path: url.pathname, query: url.searchParams, body: body && JSON.parse(body) });
    const send = (code, data) => { res.writeHead(code); res.end(data && JSON.stringify(data)); };
    const path = url.pathname.replace('/rest/api/2', '');
    if (!signedIn) return send(401);
    if (req.method !== 'GET') return send(204);
    if (path === '/myself') return send(200, {});
    if (path === '/search/jql') {
      return url.searchParams.get('nextPageToken')
        ? send(200, { issues: assigned.map(issue), isLast: true })
        : send(200, { issues: [issue('ABC-1')], nextPageToken: 'p2' });
    }
    if (path.endsWith('/comment')) return send(200, { total: 0, comments: [] });
    if (path.endsWith('/transitions')) return send(200, { transitions: [{ id: '31', to: { name: 'In Progress' } }] });
    if (path === '/user/assignable/search') return send(200, [{ accountId: 'abc', displayName: 'Asha' }]);
    if (path === '/issue/ABC-1') return send(200, issue('ABC-1'));
    send(404);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  dir = mkdtempSync(join(tmpdir(), 'jira-test-'));
  // Stand-in for notify-send that records alerts instead of showing them.
  writeFileSync(join(dir, 'notify-send'), `#!/bin/sh\necho "$@" >> "${dir}/alerts"\n`);
  chmodSync(join(dir, 'notify-send'), 0o755);
  writeFileSync(join(dir, 'systemd-run'), `#!/bin/sh\necho "$@" >> "${dir}/alerts"\n`);
  chmodSync(join(dir, 'systemd-run'), 0o755);
  env = {
    ...process.env, PATH: `${dir}:${process.env.PATH}`, XDG_STATE_HOME: dir, JIRA_BASE_URL: `http://127.0.0.1:${server.address().port}`,
    JIRA_EMAIL: 'test@example.com', JIRA_API_TOKEN: 'fake',
    VISUAL: '', EDITOR: `sh -c 'printf "New text" > "$1"' --`,
  };
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { calls = []; signedIn = true; assigned = ['XYZ-2']; });

function finish(child, input) {
  return new Promise((resolve) => {
    let out = '', answered = false;
    const onData = (d) => {
      out += d;
      if (input && !answered && out.includes('to confirm: ')) { answered = true; child.stdin.write(input); }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('close', (code) => resolve({ code, out }));
  });
}
const run = (...args) => finish(spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] }));
// script(1) provides a real pseudo-terminal
const runTty = (input, ...args) => finish(
  spawn('script', ['-qec', [process.execPath, CLI, ...args].map((a) => `'${a}'`).join(' '), '/dev/null'], { env }), input);
const writes = () => calls.filter((c) => c.method !== 'GET');

test('list gets my open tickets, all pages, without control characters', async () => {
  const { code, out } = await run('list');
  assert.equal(code, 0, out);
  assert.match(out, /ABC-1/);
  assert.match(out, /XYZ-2/);
  assert.ok(!out.includes('\u001b'));
  assert.match(calls[1].query.get('jql'), /assignee = currentUser\(\) AND statusCategory != Done/);
  assert.equal(writes().length, 0);
});

test('show and search only read', async () => {
  assert.match((await run('show', 'abc-1')).out, /Old text/);
  assert.equal(JSON.parse((await run('search', 'project = ABC', '--limit', '1', '--json')).out).length, 1);
  assert.equal(writes().length, 0);
});

test('a bad token is an error, not an empty list', async () => {
  signedIn = false;
  const { code, out } = await run('list');
  assert.equal(code, 1);
  assert.match(out, /401.*JIRA_API_TOKEN/);
});

const edits = [
  [['assign', 'ABC-1', 'Asha'], 'PUT', '/issue/ABC-1/assignee', { accountId: 'abc' }],
  [['describe', 'ABC-1'], 'PUT', '/issue/ABC-1', { fields: { description: 'New text' } }],
  [['comment', 'ABC-1', 'Hello there'], 'POST', '/issue/ABC-1/comment', { body: 'Hello there' }],
  [['move', 'ABC-1', 'in progress'], 'POST', '/issue/ABC-1/transitions', { transition: { id: '31' } }],
];
for (const [args, method, path, body] of edits) {
  test(`${args[0]}: refused without a terminal, cancellable, sent when confirmed`, async () => {
    assert.match((await run(...args)).out, /interactive terminal/);
    assert.equal(calls.length, 0);

    assert.match((await runTty('no\n', ...args)).out, /Cancelled/);
    assert.equal(writes().length, 0);

    assert.match((await runTty('\x04', ...args)).out, /Cancelled/);
    assert.equal(writes().length, 0);

    const { out } = await runTty('ABC-1\n', ...args);
    assert.match(out, /Done\./);
    assert.deepEqual(writes().map(({ query, ...c }) => c), [{ method, path: `/rest/api/2${path}`, body }]);
  });
}

test('check: silent first run, alerts once per new ticket, again after it comes back', async () => {
  const alerts = () => { try { return readFileSync(join(dir, 'alerts'), 'utf8'); } catch { return ''; } };
  const count = (text) => alerts().split(text).length - 1;

  assert.match((await run('check')).out, /Remembered 2/);
  assert.equal(alerts(), '');

  assigned = ['XYZ-2', 'ABC-9'];
  assert.match((await run('check')).out, /New: ABC-9/);
  assert.match((await run('check')).out, /Nothing new/);
  assert.equal(count('New Jira ticket: ABC-9'), 1);

  signedIn = false;
  assert.equal((await run('check')).code, 1);
  await run('check');
  assert.equal(count('alerts have stopped'), 1);
  signedIn = true;

  assigned = ['XYZ-2'];
  await run('check');
  assigned = ['XYZ-2', 'ABC-9'];
  await run('check');
  assert.equal(count('New Jira ticket: ABC-9'), 2);
  assert.equal(writes().length, 0);
});
