// Checks each thing the project depends on, the same way a real job uses it.
import { mkdirSync, realpathSync, rmSync } from 'node:fs';
import { run } from './exec.js';
import { mailEnabled, mailTo, sendMail } from './mail.js';
import { statePath } from './state.js';
import { baseBranches, findRepos, runSandboxed } from './work.js';

export async function doctor(jira, print) {
  const checks = {
    Jira: async () => `signed in as ${(await jira.me()).displayName}`,
    Repositories: async () => {
      const repos = await findRepos(realpathSync(process.env.REPOS_DIR), baseBranches());
      if (!repos.length) throw new Error('none found in REPOS_DIR');
      return repos.map((r) => `${r.name} (${r.base})`).join(', ');
    },
    'Pull requests': async () => `signed in to GitHub as ${await run('gh', ['api', 'user', '--jq', '.login'])}`,
    Claude: async () => {
      const workspace = statePath('jobs', `doctor-${process.pid}`);
      mkdirSync(workspace, { recursive: true });
      try {
        const { code, stdout, stderr } = await runSandboxed([], workspace,
          ['-p', 'Run the command `echo sandbox-$((40+2))` and reply with only its output.', '--tools', 'Bash', '--allowedTools', 'Bash', '--strict-mcp-config']);
        if (!stdout.includes('sandbox-42')) throw new Error(`exit ${code}. ${(stdout + stderr).trim().slice(-300)}`);
        return 'signed in and working inside the sandbox';
      } finally {
        rmSync(workspace, { recursive: true, force: true });
      }
    },
    Email: async () => {
      if (!mailEnabled()) return 'not set up, so alerts go to the desktop';
      await sendMail('Jira Autopilot: test email', '<p>Email is working.</p>');
      return `test email sent to ${mailTo()}`;
    },
  };
  const results = await Promise.all(Object.entries(checks).map(async ([name, check]) => {
    try { return [true, name, await check()]; } catch (err) { return [false, name, err.message]; }
  }));
  for (const [ok, name, detail] of results) print(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${detail}`);
  return results.every(([ok]) => ok);
}
