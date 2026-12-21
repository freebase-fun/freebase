#!/bin/sh
# Exercise the writer against a private local mirror. No network pushes.
set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
# An isolated named branch works even when CI checks out a shallow detached ref.
script="$PWD/examples/lab/promote.sh"
git init -q --bare -b main "$dir/mirror.git"
git init -q -b main "$dir/checkout"
cd "$dir/checkout"
git remote add origin "$dir/mirror.git"
mkdir -p .github/workflows
echo initial > .github/workflows/examples.yml
git add -- .github/workflows/examples.yml
git -c user.name=fixture -c user.email=fixture@example.test commit -qm initial
git push -q origin main
export GITHUB_REF_NAME=main
sh "$script"
first=$(git rev-parse origin/examples/verified)
sh "$script"
test "$first" = "$(git rev-parse origin/examples/verified)"
echo fixture > fixture
git add -- fixture
sh "$script"
second=$(git rev-parse origin/examples/verified)
test "$first" != "$second"
git merge-base --is-ancestor "$first" "$second"
test "$(git rev-parse "$second^{tree}")" = "$(git write-tree)"
test "$(git rev-parse HEAD)" = "$(git rev-parse "origin/$GITHUB_REF_NAME")"
echo fixture >> .github/workflows/examples.yml
git add -- .github/workflows/examples.yml
if sh "$script"; then exit 1; fi
test "$second" = "$(git rev-parse origin/examples/verified)"
