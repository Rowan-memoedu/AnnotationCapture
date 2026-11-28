#!/bin/sh
# Run in the Mac maintenance checkout after it has reached the selected source.
set -eu
source_commit=$1
version=$2
operation=${3:-install}
test "$(/usr/bin/uname -m)" = arm64
test "$(git rev-parse HEAD)" = "$source_commit"
test -z "$(git status --porcelain --untracked-files=normal)"
export ANNOTATION_PRODUCT_VERSION="$version"
export ANNOTATION_ARTIFACTS="$HOME/Agent/Artifacts/AnnotationCapture"
export NODE_USE_ENV_PROXY=1 NODE_USE_SYSTEM_CA=1
receipt="$ANNOTATION_ARTIFACTS/release/mac-local-receipt.json"
zip="$ANNOTATION_ARTIFACTS/release/AnnotationCapture-$version-macos-arm64.zip"
assessment=local
set --
if [ "${ANNOTATION_MAC_DISTRIBUTION:-local}" = public ]; then
    assessment=accepted
    set -- --public
fi
if ! python3 -c 'import json,sys,pathlib; p=pathlib.Path(sys.argv[1]); r=json.loads(p.read_bytes()) if p.exists() else {}; sys.exit(0 if r.get("source")==sys.argv[2] and r.get("version")==sys.argv[3] and r.get("gatekeeper")==sys.argv[5] and pathlib.Path(sys.argv[4]).is_file() else 1)' "$receipt" "$source_commit" "$version" "$zip" "$assessment"; then
    python3 scripts/test_product_release.py
    npm exec --yes --package=pnpm@10.17.0 -- pnpm install --frozen-lockfile
    npm run typecheck
    npm test
    npm run release:mac
    python3 scripts/verify-mac-package.py "$zip" "$version" "$source_commit" "$receipt" "$@"
fi
if [ "$operation" != prepare-only ]; then
    python3 scripts/install-mac-local.py "$zip" "$receipt"
fi
