#!/bin/sh
# Run only from the trusted workflow after checking the exact candidate tree.
set -eu
fail() {
  echo "$1" >&2
  exit 1
}
branch=examples/verified
git diff --cached --quiet HEAD -- .github/workflows || fail "Refusing workflow edits"
tree=$(git write-tree)
base=$(git rev-parse HEAD)
test "$(git ls-remote origin "refs/heads/$GITHUB_REF_NAME" | cut -f1)" = "$base" || fail "Default branch moved or could not be read"
set -- -p "$base"
if git show-ref --verify --quiet "refs/remotes/origin/$branch"; then
  prior=$(git rev-parse "origin/$branch")
  test "$(git show -s --format=%s "$prior")" = "chore(examples): refresh verified lab" || fail "Unexpected prior commit on $branch"
  if [ "$(git rev-parse "$prior^{tree}")" = "$tree" ]; then
    echo 'Already verified'
    exit 0
  fi
  set -- "$@" -p "$prior"
fi
commit=$(git -c user.name=github-actions -c 'user.email=41898282+github-actions[bot]@users.noreply.github.com' commit-tree "$tree" "$@" -m "chore(examples): refresh verified lab")
git push origin "$commit:refs/heads/$branch"
