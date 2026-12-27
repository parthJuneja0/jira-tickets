# jira-tickets

Read Jira tickets from the terminal, and edit them with manual confirmation. Needs Node 20.12+; nothing to install.

## Setup

1. Create an API token: https://id.atlassian.com/manage-profile/security/api-tokens
2. `cp .env.example .env && chmod 600 .env`
3. Fill in your Jira email and the token in `.env`. The file is gitignored; never commit or share it.

## Read

    npm run jira -- list
    npm run jira -- show ABC-123
    npm run jira -- search "project = ABC AND status = 'In Progress'"

`list` covers every project, open tickets only (`--all` adds done ones). For JSON, run
`node src/cli.js list --json`.

## Edit

    npm run jira -- assign ABC-123 "Full Name"
    npm run jira -- describe ABC-123
    npm run jira -- comment ABC-123 "Fix is ready to test"
    npm run jira -- move ABC-123 "In Progress"

Each command shows the change and asks you to type the ticket key. Without an interactive
terminal, edits are refused. This prevents accidental edits by scripts; it is not a security
boundary, because the token itself can edit anything you can.

## Alerts

A systemd user timer runs `check` every 2 minutes while you are logged in. The first run only
remembers your current tickets. It only reads from Jira.

    # on
    systemctl --user link "$PWD/systemd/jira-tickets.service"
    systemctl --user enable --now "$PWD/systemd/jira-tickets.timer"
    # off
    systemctl --user disable --now jira-tickets.timer
    # recent checks
    journalctl --user -u jira-tickets.service -n 20

The service file contains the path to this folder; update it if you move the project.

## Automatic fixes

With `AUTO_WORK=true` in `.env`, a newly assigned ticket is also queued for Claude:

1. The latest base branch of every repository in `REPOS_DIR` is checked out in a separate
   worktree. Your own checkouts, uncommitted work and stashes are not touched.
2. Claude reads the ticket and its screenshots, picks the repositories, and makes the fix.
3. Each changed repository gets a commit on a new local branch, `fix/<KEY>-<words>`. Jira is
   not changed. If the ticket is unclear, you get questions instead.
4. With `OPEN_PR=true`, the branch is pushed and a pull request to the base branch is opened. This
   needs `gh auth login`; without it you get a link to a filled-in pull request page. Branches that
   change `.github/` are not pushed. Nothing is ever merged.
5. A desktop alert tells you it is done, and the ticket is added to that day's report.

Daily reports are HTML files such as `2026-01-31-Saturday.html` in `~/Documents/Jira Reports`
(change it with `REPORTS_DIR`). Each has a Summary tab and a short tab per ticket, with links to the
ticket and pull requests. A day runs from 8 AM to 8 AM and is named after the date it starts on.
Days without work have no file. Longer notes on each ticket, with test
steps, are in `~/.local/state/jira-tickets/reports/`.

Setup: Linux with `bwrap` (bubblewrap), Claude Code signed in, and `REPOS_DIR` and `BASE_BRANCH`
set in `.env`. Turn on alerts first (above), then:

    # on
    systemctl --user link "$PWD/systemd/jira-work.service"
    systemctl --user enable --now "$PWD/systemd/jira-work.path"
    # off
    systemctl --user disable --now jira-work.path
    # progress
    journalctl --user -u jira-work.service -f

Try it without waiting for a ticket: `npm run jira -- mock <KEY>` replays one of your open tickets
as if it had just been assigned.

Claude runs in a sandbox without your SSH keys, `.env` files or desktop session, and can only write
to the worktrees. It does have internet access and its own Claude sign-in, so review its changes
before running or merging them. Commit hooks are skipped, because they would run its code outside
the sandbox.

## On/off switch

`./switch.sh on`, `./switch.sh off` and `./switch.sh status` control alerts and automatic fixes
together. The choice survives a restart. Turning it off stops a ticket in progress; that ticket
starts again when you turn it back on, along with any assigned in the meantime.

On GNOME 42 the same switch can sit in the system menu (the one with Wi-Fi and Power Off):

    ln -s "$PWD/gnome-extension" ~/.local/share/gnome-shell/extensions/jira-tickets@local

Log out and in, then run `gnome-extensions enable jira-tickets@local`.

## Email and servers

Alerts can be emailed from a Gmail account instead of shown on the desktop. Turn on 2-Step
Verification in the Google account, create an app password at
https://myaccount.google.com/apppasswords, and fill in the `GMAIL_` settings in `.env`. Emails
contain ticket titles, summaries of the changes and links, so check that your company allows that.

To also get the daily report by email at 8 AM India time:

    systemctl --user link "$PWD/systemd/jira-daily.service"
    systemctl --user enable --now "$PWD/systemd/jira-daily.timer"

It works on a laptop too. If the laptop is off or asleep at 8 AM, the email goes out once it is back on.
To send it right away, `npm run jira -- daily-email` sends the report for the last
8 AM to 8 AM, plus what is being worked on now and what is waiting. [DEPLOY.md](DEPLOY.md)
explains how to run everything on a server. `npm run jira -- doctor` checks the whole setup.

## Test

`npm test` uses a fake local Jira and needs the Linux `script` command.
