import { execFileSync } from 'node:child_process';
import { esc, link } from './html.js';
import { mailEnabled, sendMail } from './mail.js';

// Emails the alert if email is set up, otherwise shows it on the desktop.
// links ([{ label, url }]) only appear in emails: GNOME does not reliably pass on clicks.
// A failed alert is logged, never thrown: it must not undo or repeat the work it is about.
export async function notify(title, body, links = []) {
  try {
    if (mailEnabled()) {
      await sendMail(title, `<div style="font:15px/1.5 Segoe UI,sans-serif"><p>${esc(body).replace(/\n/g, '<br>')}</p>${
        links.map(({ label, url }) => `<p>${link(url, label)}</p>`).join('')}</div>`);
    } else {
      // GNOME shows numeric codes such as &#39; as they are, so only escape what it needs.
      const text = body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      execFileSync('notify-send', ['--app-name=Jira', '--icon=dialog-information', '--', title, text], { timeout: 10_000 });
    }
  } catch (err) {
    console.error(`Alert "${title}" was not delivered: ${err.message}`);
  }
}
