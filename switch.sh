#!/bin/sh
# Turns the whole project on or off. The choice survives a restart.
# Usage: switch.sh on|off|status
set -eu
home=$(dirname "$(readlink -f "$0")")
units=$home/systemd

# With JIRA_SERVER in .env, the switch controls the project on that server.
server=$(sed -n 's/^JIRA_SERVER=//p' "$home/.env" 2>/dev/null | tail -n 1)
if [ -n "$server" ]; then
  case "$server" in -*) echo "JIRA_SERVER is not valid" >&2; exit 2 ;; esac
  case "${1:-}" in on|off|status) ;; *) echo "Usage: $0 on|off|status" >&2; exit 2 ;; esac
  exec ssh -o BatchMode=yes -o ConnectTimeout=5 "$server" "Documents/Github/jira-tickets/switch.sh $1"
fi

case "${1:-}" in
  on)
    # Linked by path each time, because "disable" also removes the links.
    systemctl --user --quiet link "$units/jira-tickets.service" "$units/jira-work.service"
    systemctl --user --quiet enable --now "$units/jira-tickets.timer" "$units/jira-work.path"
    ;;
  off)
    # Stop before disabling: "disable" removes the links, and systemd cannot
    # cleanly stop a timer whose file is gone. Triggers first, then their jobs.
    for unit in jira-tickets.timer jira-work.path jira-tickets.service jira-work.service; do
      # A ticket stopped halfway stays queued and starts again after "on".
      systemctl --user stop "$unit" 2>/dev/null || true
    done
    for unit in jira-tickets.timer jira-work.path; do
      if systemctl --user --quiet is-enabled "$unit" 2>/dev/null; then
        systemctl --user --quiet disable "$unit"
      fi
    done
    ;;
  status) ;;
  *) echo "Usage: $0 on|off|status" >&2; exit 2 ;;
esac

if systemctl --user --quiet is-active jira-tickets.timer && systemctl --user --quiet is-active jira-work.path; then
  echo on
else
  echo off
fi
