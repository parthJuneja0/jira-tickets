// Sends email from a Gmail account, using an app password.
import { randomUUID } from 'node:crypto';
import { connect as connectPlain } from 'node:net';
import { createInterface } from 'node:readline';
import { connect as connectTls } from 'node:tls';

const NEEDED = ['GMAIL_ADDRESS', 'GMAIL_APP_PASSWORD'];
const TIMEOUT_MS = 30_000;
const RETRY_WAIT_MS = 2000;

export const mailTo = () => process.env.MAIL_TO || process.env.GMAIL_ADDRESS;

export function mailEnabled() {
  const missing = NEEDED.filter((name) => !process.env[name]);
  if (missing.length === NEEDED.length) return false;
  if (missing.length) throw new Error(`Email is only partly set up. Missing in .env: ${missing.join(', ')}.`);
  for (const address of [process.env.GMAIL_ADDRESS, mailTo()]) {
    if (!/^[^\s<>@,]+@[^\s<>@,]+$/.test(address)) throw new Error(`"${address}" in .env is not an email address.`);
  }
  return true;
}

const base64 = (text) => Buffer.from(text).toString('base64');
const lines = (text) => base64(text).replace(/.{76}/g, '$&\r\n');
// Encoded in short pieces, since headers have a line length limit. This also keeps line breaks out.
const header = (text) => (text.match(/.{1,14}/gsu) ?? []).map((part) => `=?UTF-8?B?${base64(part)}?=`).join('\r\n ');

function compose(from, to, subject, html, attachments) {
  const boundary = randomUUID();
  const part = (headers, content) => `--${boundary}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n${headers}\r\n${lines(content)}\r\n`;
  return [
    `From: Jira Autopilot <${from}>`, `To: <${to}>`, `Subject: ${header(subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`, `Message-ID: <${randomUUID()}@jira-autopilot>`,
    'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${boundary}"`, '',
    `${part('', html)}${attachments.map(({ name, content }) => part(`Content-Disposition: attachment; filename="${name}"\r\n`, content)).join('')}--${boundary}--`,
  ].join('\r\n');
}

async function deliver(from, password, to, message) {
  // Overridable for tests only; anywhere else the password must travel encrypted.
  const testPort = /^127\.0\.0\.1:(\d+)$/.exec(process.env.MAIL_TEST_SERVER ?? '')?.[1];
  const socket = testPort
    ? connectPlain(Number(testPort), '127.0.0.1')
    : connectTls({ host: 'smtp.gmail.com', port: 465, servername: 'smtp.gmail.com' });
  const timer = setTimeout(() => socket.destroy(new Error('no answer in time')), TIMEOUT_MS);
  let problem;
  socket.on('error', (err) => { problem = err; });
  const input = createInterface({ input: socket });
  input.on('error', () => {}); // the socket's own handler has it
  const replies = input[Symbol.asyncIterator]();

  let handedOver = false;
  const step = async (expected, command) => {
    if (command) socket.write(`${command}\r\n`);
    for (;;) {
      const { value: line, done } = await replies.next();
      if (done) {
        const err = new Error(`Could not reach Gmail: ${problem?.message ?? 'the connection was closed'}`);
        // Once the message is handed over it may have been sent, and a retry would send it twice.
        throw Object.assign(err, { temporary: !handedOver });
      }
      if (/^\d{3}-/.test(line)) continue; // more lines follow
      if (line.startsWith(expected)) return;
      const hint = line.startsWith('535') ? ' Check GMAIL_ADDRESS and GMAIL_APP_PASSWORD in .env.' : '';
      throw Object.assign(new Error(`Gmail answered: ${line}${hint}`), { temporary: line.startsWith('4') });
    }
  };
  try {
    await step('220');
    await step('250', 'EHLO jira-autopilot');
    await step('235', `AUTH PLAIN ${base64(`\0${from}\0${password}`)}`);
    await step('250', `MAIL FROM:<${from}>`);
    await step('250', `RCPT TO:<${to}>`);
    await step('354', 'DATA');
    handedOver = true;
    await step('250', `${message}\r\n.`);
    socket.write('QUIT\r\n');
  } finally {
    clearTimeout(timer);
    socket.end();
    socket.unref();
  }
}

export async function sendMail(subject, html, attachments = []) {
  const from = process.env.GMAIL_ADDRESS;
  const password = process.env.GMAIL_APP_PASSWORD.replace(/\s/g, ''); // Google shows it with spaces
  const message = compose(from, mailTo(), subject, html, attachments);
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await deliver(from, password, mailTo(), message);
    } catch (err) {
      if (!err.temporary || attempt === 3) throw new Error(`Email not sent. ${err.message}`);
    }
    await new Promise((r) => { setTimeout(r, RETRY_WAIT_MS * attempt); });
  }
}
