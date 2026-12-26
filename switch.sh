#!/bin/sh
# Turns the whole project on or off. The choice survives a restart.
# Usage: switch.sh on|off|status
set -eu
units=$(dirname "$(readlink -f "$0")")/systemd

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
