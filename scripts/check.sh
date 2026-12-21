#!/usr/bin/env bash
# Everything that a change must pass: the types and all tests. Uses nothing of the Claude plan.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ -d node_modules ]] || bun install --frozen-lockfile
bun run typecheck
# Test files side by side; four, because many of them start git over and over.
bun test --parallel=4
