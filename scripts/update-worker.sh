#!/usr/bin/env bash
# What the "Update Worker" workflow does. It lives here rather than in the
# workflow because the Web Update can bring a new version of this file, but
# GitHub doesn't let it change workflows.
#   update-worker.sh "Update the Worker" | "Undo the last update" | "Only check, change nothing"
set -euo pipefail
WHAT="${1:-}"
BACKUP=worker-before-update
tmp="${RUNNER_TEMP:-$(mktemp -d)}"
stop() { echo "❌ $1" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"; exit 1; }

# The Worker's address is in site/settings.js; its name is the first part of
# a workers.dev address (your own domain: set the variable WORKER_NAME).
WORKER_URL=$(node -e 'process.stdout.write((/^\s*workerUrl:\s*"([^"]*)"/m.exec(require("fs").readFileSync("site/settings.js", "utf8")) || [])[1] || "")')
[ -n "$WORKER_URL" ] || stop "site/settings.js has no Worker address yet (setup step 5). Nothing was changed."
if [ -z "${WORKER_NAME:-}" ]; then
  WORKER_NAME=$(node -e 'const h = new URL(process.argv[1]).hostname; process.stdout.write(h.endsWith(".workers.dev") ? h.split(".")[0] : "")' "$WORKER_URL")
fi
[ -n "$WORKER_NAME" ] || stop "Your Worker's address doesn't show its name. In GitHub: Settings → Secrets and variables → Actions → Variables, add WORKER_NAME. Nothing was changed."
export WORKER_URL WORKER_NAME

new="$tmp/new.mjs"
case "$WHAT" in
  "Undo the last update")
    git fetch -q --depth=1 origin "$BACKUP" || stop "There's no earlier update to undo. Nothing was changed."
    git show FETCH_HEAD:worker.js > "$new" ;;
  "Update the Worker" | "Only check, change nothing") cp worker/worker.js "$new" ;;
  *) stop "Unknown choice. Nothing was changed." ;;
esac
node --check "$new" || stop "The code has a mistake in it. Nothing was changed."

if [ "$WHAT" = "Only check, change nothing" ]; then exec node scripts/update-worker.mjs check "$new"; fi

node scripts/update-worker.mjs save "$tmp/live.js"
# Keep the code that's live now, for Undo. Same code again: keep the older copy.
if [ "$WHAT" = "Update the Worker" ] && ! cmp -s "$tmp/live.js" "$new"; then
  blob=$(git hash-object -w "$tmp/live.js")
  tree=$(printf '100644 blob %s\tworker.js\n' "$blob" | git mktree)
  commit=$(git -c user.name="tracker-updates" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
    commit-tree "$tree" -m "Worker code that was live before the update of $(date -u +%Y-%m-%d)")
  git push -q --force origin "$commit:refs/heads/$BACKUP"
fi
exec node scripts/update-worker.mjs put "$new"
