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

## Test

`npm test` uses a fake local Jira and needs the Linux `script` command.
