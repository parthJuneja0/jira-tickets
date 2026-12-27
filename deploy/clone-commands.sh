#!/bin/sh
# Run on the laptop: prints the commands that recreate your repositories on the server.
# Usage: deploy/clone-commands.sh > clone.sh   (then copy clone.sh to the server and run it there)
set -eu
home=$(dirname "$(dirname "$(readlink -f "$0")")")
root=$(sed -n 's/^REPOS_DIR=//p' "$home/.env" | tail -n 1)
bases=$(sed -n 's/^BASE_BRANCH=//p' "$home/.env" | tail -n 1 | tr ',' ' ')
cd "$root"
echo "set -eu"
echo 'mkdir -p ~/Documents/Github && cd ~/Documents/Github'
# Sorted, so outer repositories come before the ones nested inside them.
find . -maxdepth 4 -name node_modules -prune -o -type d -name .git -print 2>/dev/null | sort | while read -r git; do
  dir=${git%/.git}; dir=${dir#./}
  for base in $bases; do
    if git -C "$dir" ls-remote --exit-code --heads origin "$base" >/dev/null 2>&1; then
      # An outer repository may leave an empty folder where the nested one goes; clone accepts that.
      echo "git clone --branch '$base' '$(git -C "$dir" config remote.origin.url)' '$dir'"
      if git -C "$dir" cat-file -e "refs/remotes/origin/$base:package-lock.json" 2>/dev/null; then
        echo "(cd '$dir' && npm ci)"
      elif git -C "$dir" cat-file -e "refs/remotes/origin/$base:package.json" 2>/dev/null; then
        echo "(cd '$dir' && npm install --no-package-lock)"
      fi
      break
    fi
  done
done
