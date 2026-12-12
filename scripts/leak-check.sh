#!/usr/bin/env bash
#
# leak-check.sh - fail when a tracked file holds private data.
#
#   bash scripts/leak-check.sh [repo-root]
#
# It lists the tracked files with git and hands them to
# scripts/leak-check/scan.mjs, which reports each finding as
# "path:line: rule". The rules are listed in that file's header.
#
# The private-name rule reads its digests from the file that
# LEAK_CHECK_DIGESTS names. Without that variable it reads
# scripts/leak-check/private-digests.txt, which holds no digests in this
# public repository, so the rule finds nothing.
#
# Exit 0: no finding. Exit 1: at least one finding.
# Exit 2: the root is not a git work tree, git cannot list its files,
# node is not installed, or LEAK_CHECK_DIGESTS names a file that cannot
# be read.

set -uo pipefail
unset CDPATH

HERE=$(cd "$(dirname "$0")" && pwd -P)
ROOT=${1:-$HERE/..}

main() {
	local top digests=$HERE/leak-check/private-digests.txt
	if ! ROOT=$(cd "$ROOT" 2>/dev/null && pwd -P) ||
		! top=$(git -C "$ROOT" rev-parse --show-toplevel 2>/dev/null); then
		echo "leak-check: $ROOT is not inside a git work tree" >&2
		exit 2
	fi
	if ! command -v node >/dev/null 2>&1; then
		echo "leak-check: node is not installed" >&2
		exit 2
	fi
	if [[ -n ${LEAK_CHECK_DIGESTS-} ]]; then
		if [[ ! -f $LEAK_CHECK_DIGESTS || ! -r $LEAK_CHECK_DIGESTS ]]; then
			echo "leak-check: LEAK_CHECK_DIGESTS names no readable file: $LEAK_CHECK_DIGESTS" >&2
			exit 2
		fi
		digests=$LEAK_CHECK_DIGESTS
	fi
	node "$HERE/leak-check/scan.mjs" "$top" "$digests"
}

main
