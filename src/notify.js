import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ALERT = fileURLToPath(new URL('./alert.py', import.meta.url));

// links: [{ label, url }] become buttons. Clicking the alert itself opens the first one.
export function notify(title, body, links = []) {
  // Notification bodies accept markup, and ticket text is written by others.
  const safe = body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const web = links.filter(({ url }) => url.startsWith('https://'));
  if (!web.length) {
    execFileSync('notify-send', ['--app-name=Jira', '--icon=dialog-information', '--', title, safe], { timeout: 10_000 });
    return;
  }
  // A separate unit, because the alert can wait for hours and must outlive this process.
  // KillMode: a browser started by the click must outlive the unit. $$: systemd expands $.
  execFileSync('systemd-run', [
    '--user', '--collect', '--quiet', '--property=KillMode=process', '--',
    ...['/usr/bin/python3', '-I', ALERT, title, safe, ...web.flatMap(({ label, url }) => [label, url])]
      .map((a) => a.replace(/\$/g, '$$$$')),
  ], { timeout: 10_000 });
}
