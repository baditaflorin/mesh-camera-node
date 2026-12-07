#!/usr/bin/env bash
# remote.sh <command...>
# Runs a heavy Node job (typecheck, vitest, build) on the build server through
# ~/bin/serverlab/heavy-run.sh instead of this Mac. package.json depends on
# file:../mesh-common, which does not exist on the server, so this stages a copy
# of the app with a trimmed mesh-common vendored next to it and points the
# dependency and tsconfig there. The staged copy is throw-away.
#   scripts/remote.sh npx tsc --noEmit -p tsconfig.app.json
#   scripts/remote.sh npx vitest run
#   scripts/remote.sh npm run build
set -euo pipefail
[ $# -ge 1 ] || { sed -n '2,12p' "$0" >&2; exit 64; }
APP="$(cd "$(dirname "$0")/.." && pwd)"
COMMON="$(cd "$APP/../mesh-common" && pwd)"
STAGE="${STAGE:-$(mktemp -d "${TMPDIR:-/tmp}/mcn-stage.XXXXXX")}"
KEY="${KEY:-meshcamnode}"

rsync -a --delete --exclude node_modules --exclude .git --exclude docs --exclude test-results --exclude package-lock.json "$APP"/ "$STAGE"/
mkdir -p "$STAGE/vendor/mesh-common"
rsync -a --delete --exclude node_modules "$COMMON/src" "$COMMON/testing" "$COMMON/presets" "$COMMON/package.json" "$STAGE/vendor/mesh-common/"
sed -i.bak 's#file:../mesh-common#file:./vendor/mesh-common#' "$STAGE/package.json"
sed -i.bak 's#\.\./mesh-common#./vendor/mesh-common#g' "$STAGE/tsconfig.app.json"
rm -f "$STAGE"/*.bak

exec "$HOME/bin/serverlab/heavy-run.sh" --mem 3g "$KEY" "$STAGE" "$@"
