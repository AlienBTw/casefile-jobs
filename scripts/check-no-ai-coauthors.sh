#!/usr/bin/env sh
set -eu

# Single source of truth for blocked AI attribution patterns (case-insensitive ERE).
# Names match only as whole words (Cursor, Cursor Agent, cursoragent@cursor.com,
# Claude, Anthropic, noreply@anthropic.com), so "Precursor" or
# "x@recursor.example.com" are not flagged. \b and \w are not portable, so the
# boundaries are spelled out: start/end of line or any non-alphanumeric character.
# Keep this identical to AI_REGEX in .githooks/commit-msg.
AI_REGEX='(^|[^[:alnum:]])(claude|anthropic|cursor|cursoragent)([^[:alnum:]]|$)'
ZERO_SHA='0000000000000000000000000000000000000000'

commit_exists() {
  git cat-file -e "$1^{commit}" 2>/dev/null
}

resolve_commits() {
  if [ "$#" -gt 0 ]; then
    git rev-list "$@"
    return
  fi

  event="${EVENT_NAME:-${GITHUB_EVENT_NAME:-}}"

  if [ "$event" = "pull_request" ]; then
    base="${BASE_SHA:-}"
    head="${HEAD_SHA:-HEAD}"
    if [ -n "$base" ] && commit_exists "$base" && commit_exists "$head"; then
      mb=$(git merge-base "$base" "$head" 2>/dev/null || printf '%s' "$base")
      git rev-list "$mb..$head"
    else
      git rev-list -n 1 "$head"
    fi
    return
  fi

  if [ "$event" = "push" ]; then
    before="${BEFORE_SHA:-}"
    after="${AFTER_SHA:-HEAD}"
    default_branch="${DEFAULT_BRANCH:-main}"
    ref_name="${REF_NAME:-${GITHUB_REF_NAME:-}}"

    if [ -z "$before" ] || [ "$before" = "$ZERO_SHA" ]; then
      # New branch: check only commits not reachable from other remote branches.
      other_refs=$(git for-each-ref --format='%(refname)' refs/remotes/origin/ | \
        grep -v "^refs/remotes/origin/HEAD$" | \
        grep -v "^refs/remotes/origin/${ref_name}$" || true)
      if [ -n "$other_refs" ]; then
        # shellcheck disable=SC2086
        git rev-list "$after" --not $other_refs
      elif commit_exists "origin/$default_branch"; then
        git rev-list "origin/$default_branch..$after"
      else
        git rev-list "$after"
      fi
      return
    fi

    if commit_exists "$before" && commit_exists "$after"; then
      git rev-list "$before..$after"
      return
    fi

    # Fallback if before SHA is not in the clone (e.g. shallow history or force-push).
    if commit_exists "origin/$default_branch"; then
      git rev-list "origin/$default_branch..$after"
    else
      git rev-list -n 1 "$after"
    fi
    return
  fi

  # Default local invocation: check HEAD against its parent if one exists.
  if commit_exists "HEAD^"; then
    git rev-list "HEAD^..HEAD"
  else
    git rev-list "HEAD"
  fi
}

commits=$(resolve_commits "$@")
if [ -z "$commits" ]; then
  exit 0
fi

failed=0

for sha in $commits; do
  author_line=$(git log -1 --format='Author: %an <%ae>' "$sha")
  committer_line=$(git log -1 --format='Committer: %cn <%ce>' "$sha")

  if printf '%s\n' "$author_line" | grep -i -E -q "$AI_REGEX"; then
    printf 'ERROR: %s has blocked AI author: %s\n' "$sha" "$author_line" >&2
    failed=1
  fi

  if printf '%s\n' "$committer_line" | grep -i -E -q "$AI_REGEX"; then
    printf 'ERROR: %s has blocked AI committer: %s\n' "$sha" "$committer_line" >&2
    failed=1
  fi

  trailer_matches=$(git log -1 --format='%B' "$sha" | \
    grep -i -E '^[[:space:]]*(co-authored-by|made-with)[[:space:]]*:' | \
    grep -i -E "$AI_REGEX" || true)

  if [ -n "$trailer_matches" ]; then
    failed=1
    printf '%s\n' "$trailer_matches" | while IFS= read -r line; do
      printf 'ERROR: %s has blocked AI trailer: %s\n' "$sha" "$line" >&2
    done
  fi
done

if [ "$failed" -ne 0 ]; then
  printf 'Hint: remove AI co-author trailers (git commit --amend or git rebase -i) and enable the local hook with: git config core.hooksPath .githooks\n' >&2
  exit 1
fi

exit 0
