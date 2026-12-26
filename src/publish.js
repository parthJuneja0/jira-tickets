// Pushes a fix branch and opens a pull request. Never merges.
import { git, run } from './exec.js';

export async function publish({ dir, branch, base }, title, body) {
  const changed = await git(dir, 'diff', '--name-only', `refs/remotes/origin/${base}...refs/heads/${branch}`);
  // Workflow files run with the repository's secrets as soon as they are pushed.
  if (changed.split('\n').some((file) => file.startsWith('.github/'))) {
    return { note: 'Not pushed: it changes .github/, so review it first.' };
  }
  await git(dir, '-c', 'core.hooksPath=/dev/null', 'push', '--quiet', 'origin', `refs/heads/${branch}:refs/heads/${branch}`);

  const remote = await git(dir, 'config', '--get', 'remote.origin.url');
  const repo = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(remote)?.[1];
  if (!repo) return { note: 'Pushed. Open the pull request by hand.' };
  // Stops text such as @name from notifying people.
  const quiet = body.replace(/@(?=\w)/g, '@\u200b');
  try {
    // gh refuses to run outside a repository, even with --repo.
    const out = await run('gh', ['pr', 'create', '--repo', repo, '--base', base, '--head', branch, '--title', title, '--body', quiet], dir);
    const url = /https:\/\/github\.com\/\S+\/pull\/\d+/.exec(out)?.[0];
    if (url) return { url, note: 'Pull request opened.' };
  } catch (err) {
    console.error(`Could not open a pull request in ${repo}: ${err.message}`);
  }
  const query = new URLSearchParams({ expand: '1', title, body: quiet.slice(0, 3000) });
  return { url: `https://github.com/${repo}/compare/${base}...${branch}?${query}`, note: 'Pushed. Use the link to create the pull request.' };
}
