// Runs the real CLI against a fake Jira on localhost. Never contacts Jira.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
let server, mailServer, sent, env, calls, signedIn, assigned, dir, mailStatus;

// Speaks just enough SMTP. mailStatus holds the answers to the next sign-ins; default: accepted.
function fakeGmail(socket) {
  let text = '', to;
  const say = (line) => socket.write(`${line}\r\n`);
  say('220 ready');
  socket.on('error', () => {});
  socket.on('data', (data) => {
    text += data;
    for (let end; (end = text.indexOf(to?.data ? '\r\n.\r\n' : '\r\n')) >= 0;) {
      const line = text.slice(0, end);
      text = text.slice(end + (to?.data ? 5 : 2));
      if (to?.data) { sent.push({ to: to.address, ...parseMail(line) }); to = null; say('250 sent'); }
      else if (line.startsWith('EHLO')) socket.write('250-hello\r\n250 AUTH PLAIN\r\n');
      else if (line.startsWith('AUTH')) {
        assert.equal(Buffer.from(line.split(' ')[2], 'base64').toString(), '\0me@example.com\0secretpassword');
        say(mailStatus.shift() ?? '235 welcome');
      } else if (line.startsWith('RCPT')) { to = { address: line.match(/<(.*)>/)[1] }; say('250 ok'); }
      else if (line === 'DATA') { to.data = true; say('354 go on'); }
      else if (line === 'QUIT') socket.end();
      else say('250 ok');
    }
  });
}

function parseMail(raw) {
  assert.ok(raw.split('\r\n').every((l) => l.length <= 78), 'a line is too long');
  const decode = (s) => Buffer.from(s, 'base64').toString();
  const boundary = raw.match(/boundary="(.*?)"/)[1];
  const [head, ...parts] = raw.split(`--${boundary}`).slice(0, -1);
  const [html, ...attachments] = parts.map((p) => {
    const [headers, ...body] = p.trim().split('\r\n\r\n');
    return { name: headers.match(/filename="(.*?)"/)?.[1], content: decode(body.join('')) };
  });
  const subject = [...head.matchAll(/=\?UTF-8\?B\?(.*?)\?=/g)].map((m) => decode(m[1])).join('');
  return { subject, html: html.content, attachments };
}

before(async () => {
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, 'http://x');
    calls.push({ method: req.method, path: url.pathname, query: url.searchParams, body: body && (body[0] === '{' ? JSON.parse(body) : body) });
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
  mailServer = createTcpServer(fakeGmail);
  await new Promise((r) => mailServer.listen(0, '127.0.0.1', r));
  dir = mkdtempSync(join(tmpdir(), 'jira-test-'));
  // Stand-in for notify-send that records alerts instead of showing them.
  writeFileSync(join(dir, 'notify-send'), `#!/bin/sh\necho "$@" >> "${dir}/alerts"\n`);
  chmodSync(join(dir, 'notify-send'), 0o755);
  env = {
    ...process.env, PATH: `${dir}:${process.env.PATH}`, XDG_STATE_HOME: dir, JIRA_BASE_URL: `http://127.0.0.1:${server.address().port}`,
    JIRA_EMAIL: 'test@example.com', JIRA_API_TOKEN: 'fake',
    // Set to empty so the real values in .env are never used by tests
    GMAIL_ADDRESS: '', GMAIL_APP_PASSWORD: '', MAIL_TO: '', AUTO_WORK: '',
    VISUAL: '', EDITOR: `sh -c 'printf "New text" > "$1"' --`,
  };
});
after(() => { server.close(); mailServer.close(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { calls = []; sent = []; signedIn = true; assigned = ['XYZ-2']; mailStatus = []; });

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
const runWith = (extra, ...args) => finish(spawn(process.execPath, [CLI, ...args], { env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] }));
const run = (...args) => runWith({}, ...args);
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

const mail = () => ({
  GMAIL_ADDRESS: 'me@example.com', GMAIL_APP_PASSWORD: 'secr etpa ssword', MAIL_TEST_SERVER: `127.0.0.1:${mailServer.address().port}`,
});

test('daily-email sends the report with links and attaches the tabbed file', async () => {
  mkdirSync(join(dir, 'jira-tickets/history'), { recursive: true });
  writeFileSync(join(dir, 'jira-tickets/history/2026-01-30.json'), JSON.stringify([{
    key: 'ABC-1', title: 'Broken <b>', ticketUrl: 'https://jira/browse/ABC-1', status: 'done', brief: 'Fixed.', changes: ['One'], time: '10:00',
    branches: [{ repo: 'app', branch: 'fix/x', url: 'https://github.com/acme/app/pull/7' }],
  }]));
  assert.equal((await runWith(mail(), 'daily-email', '2026-01-30')).code, 0);
  const [message] = sent;
  assert.match(message.subject, /^Jira work: 1 ready to test \(30 Jan, 8 AM to 31 Jan, 8 AM\)$/);
  assert.match(message.html, /href="https:\/\/github\.com\/acme\/app\/pull\/7"/);
  assert.ok(!message.html.includes('Broken <b>') && !message.html.includes('<script'));
  assert.equal(message.to, 'me@example.com');
  assert.equal(message.attachments[0].name, '2026-01-30-Friday.html');
  assert.match(message.attachments[0].content, /<nav>.*ABC-1/);
});

test('daily-email covers the last finished 8 AM to 8 AM, and says when no work was done', async () => {
  assert.equal((await runWith(mail(), 'daily-email')).code, 0);
  const end = new Date(); if (end.getHours() < 8) end.setDate(end.getDate() - 1);
  assert.match(sent[0].subject, new RegExp(`no work done \\(.* to ${end.getDate()} \\w+, 8 AM\\)$`));
  assert.match(sent[0].html, /No work was done/);
  assert.equal(sent[0].attachments.length, 0);
});

test('daily-email lists what is being worked on now and what is waiting', async () => {
  const state = join(dir, 'busy/jira-tickets');
  for (const folder of ['working', 'queue']) mkdirSync(join(state, folder), { recursive: true });
  const running = { title: 'Slow <page>', pid: process.pid, command: readFileSync('/proc/self/cmdline', 'utf8'), since: Date.now() };
  writeFileSync(join(state, 'working/ABC-1'), JSON.stringify(running));
  writeFileSync(join(state, 'working/ABC-2'), JSON.stringify({ ...running, command: 'cut short' }));
  for (const key of ['ABC-1', 'ABC-2', 'ABC-3']) writeFileSync(join(state, 'queue', key), `Title of ${key}`);
  assert.equal((await runWith({ ...mail(), XDG_STATE_HOME: join(dir, 'busy') }, 'daily-email')).code, 0);
  const [{ subject, html: content }] = sent;
  assert.match(subject, /none finished, 1 in progress, 2 waiting/);
  const [now, waiting] = content.split('Waiting');
  assert.match(now, /No ticket was finished[^]*Working on now[^]*\/browse\/ABC-1"[^]*Slow &#60;page&#62; \(started /);
  assert.ok(!now.includes('ABC-2'));
  assert.match(waiting, /ABC-2<\/a> Title of ABC-2[^]*ABC-3/);
});

test('email retries a temporary failure, and reports a permanent one without the secret', async () => {
  mailStatus = ['421 try again later'];
  assert.equal((await runWith({ ...mail(), MAIL_TO: 'other@example.com' }, 'daily-email')).code, 0);
  assert.deepEqual([mailStatus.length, sent.length, sent[0].to], [0, 1, 'other@example.com']);
  mailStatus = ['535 not accepted'];
  const { code, out } = await runWith(mail(), 'daily-email');
  assert.equal(code, 1);
  assert.match(out, /Email not sent.*535 not accepted.*GMAIL_APP_PASSWORD/);
  assert.ok(!out.includes('secr'));
  assert.match((await runWith({ GMAIL_ADDRESS: 'x' }, 'daily-email')).out, /Missing in \.env: GMAIL_APP_PASSWORD/);
});

test('with email set up, a new ticket is emailed with a link, and queued once even if the email fails', async () => {
  const extra = { ...mail(), AUTO_WORK: 'true', XDG_STATE_HOME: join(dir, 'mail-state') };
  await runWith(extra, 'check');
  assigned = [...assigned, 'ABC-9'];
  mailStatus = ['535 not accepted'];
  const { code, out } = await runWith(extra, 'check');
  assert.equal(code, 0);
  assert.match(out, /was not delivered/);
  assert.ok(existsSync(join(dir, 'mail-state/jira-tickets/queue/ABC-9')));
  assert.match((await runWith(extra, 'check')).out, /Nothing new/);

  assigned = [...assigned, 'ABC-10'];
  await runWith(extra, 'check');
  assert.equal(sent[0].subject, 'New Jira ticket: ABC-10');
  assert.match(sent[0].html, /href="[^"]*\/browse\/ABC-10"/);
});

test('switch.sh controls the server over ssh when JIRA_SERVER is set', async () => {
  const home = join(dir, 'laptop');
  mkdirSync(home);
  copyFileSync(fileURLToPath(new URL('../switch.sh', import.meta.url)), join(home, 'switch.sh'));
  chmodSync(join(home, 'switch.sh'), 0o755);
  writeFileSync(join(home, '.env'), 'JIRA_SERVER=me@server\n');
  writeFileSync(join(dir, 'ssh'), '#!/bin/sh\necho "$@"\n');
  chmodSync(join(dir, 'ssh'), 0o755);
  const { out } = await finish(spawn(join(home, 'switch.sh'), ['off'], { env }));
  assert.match(out, /me@server Documents\/Github\/jira-tickets\/switch\.sh off/);
  assert.equal((await finish(spawn(join(home, 'switch.sh'), ['off; reboot'], { env }))).code, 2);
});
