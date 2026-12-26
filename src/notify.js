import { execFileSync } from 'node:child_process';

// Plain text only: GNOME does not reliably pass on clicks, so links go in the daily report.
export function notify(title, body) {
  // Notification bodies accept markup, and ticket text is written by others.
  const safe = body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  execFileSync('notify-send', ['--app-name=Jira', '--icon=dialog-information', '--', title, safe], { timeout: 10_000 });
}
