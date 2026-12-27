# Running on a server

Run the project in one place only. Two copies would work on every ticket twice.

## 1. What to ask IT for

**A server:** Ubuntu 22.04, 4 CPUs, 16 GB memory, 50 GB disk, always on, reachable by SSH from your
laptop. It needs outgoing internet access to Jira, GitHub, Claude, npm and Gmail (port 465). Use a normal
user account with a home folder under `/home`, not root.

**GitHub:** ideally a separate bot account with write access to only the repositories you need.

## 2. Install the tools (on the server)

    sudo apt install -y git bubblewrap curl
    curl -fsSL https://claude.ai/install.sh | bash

Also install Node.js 22 (https://nodejs.org) and the GitHub CLI (https://cli.github.com) so that
`node`, `npm` and `gh` are in `/usr/bin`.

## 3. GitHub access (on the server)

    ssh-keygen -t ed25519

Leave the passphrase empty, because nobody is there to type it. Add `~/.ssh/id_ed25519.pub` to the
GitHub account, then:

    ssh -T git@github.com
    gh auth login
    git config --global user.name "NAME"
    git config --global user.email "EMAIL"

## 4. Copy the code

On your laptop, list your repositories and copy the list over:

    deploy/clone-commands.sh > /tmp/clone.sh
    scp /tmp/clone.sh user@server:

On the server, clone them and this project. Keep these folder names, because the services use them:

    sh ~/clone.sh
    cd ~/Documents/Github
    git clone <address of this project> jira-tickets

## 5. Settings (on the server)

    cd ~/Documents/Github/jira-tickets
    cp .env.example .env && chmod 600 .env
    nano .env

Fill in the Jira settings, `REPOS_DIR`, `BASE_BRANCH`, `AUTO_WORK=true`, `OPEN_PR=true` and the
`GMAIL_` settings (see the README). For `CLAUDE_CODE_OAUTH_TOKEN`, run `claude setup-token` on your laptop and paste
the result. It lasts one year.

Then check everything. It also sends you a test email:

    npm run jira -- doctor

## 6. Start it

First turn the laptop copy off, on the laptop: `./switch.sh off`. Then on the server:

    sudo loginctl enable-linger "$USER"     # keeps it running after you log out
    ./switch.sh on
    systemctl --user link "$PWD/systemd/jira-daily.service"
    systemctl --user enable --now "$PWD/systemd/jira-daily.timer"

The first check only remembers your current tickets. The daily email arrives at 8 AM India time,
covers the 24 hours before it, and is not affected by the switch.

## 7. Control it from the laptop

Your laptop must be able to `ssh user@server` without typing a password. Then add this line to
`.env` on the laptop:

    JIRA_SERVER=user@server

`switch.sh` and the menu switch now control the server.

## Later

    journalctl --user -u jira-work.service -f      # watch it work
    git pull                                       # update this project

To cut off access quickly, revoke the Jira token, the Claude token, the GitHub key and `gh` login,
and the Gmail app password.
