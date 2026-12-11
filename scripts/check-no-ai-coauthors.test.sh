#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GUARD_SCRIPT="$REPO_ROOT/scripts/check-no-ai-coauthors.sh"
HOOK_SCRIPT="$REPO_ROOT/.githooks/commit-msg"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

PASS_COUNT=0
FAIL_COUNT=0

assert_guard_fails() {
  local name="$1"
  local repo="$2"
  local range="$3"
  if (cd "$repo" && sh "$GUARD_SCRIPT" "$range" >/dev/null 2>&1); then
    echo "FAIL [expected guard to fail]: $name" >&2
    FAIL_COUNT=$((FAIL_COUNT + 1))
  else
    echo "PASS [guard failed as expected]: $name"
    PASS_COUNT=$((PASS_COUNT + 1))
  fi
}

assert_guard_passes() {
  local name="$1"
  local repo="$2"
  local range="$3"
  if (cd "$repo" && sh "$GUARD_SCRIPT" "$range" >/dev/null 2>&1); then
    echo "PASS [guard passed as expected]: $name"
    PASS_COUNT=$((PASS_COUNT + 1))
  else
    echo "FAIL [expected guard to pass]: $name" >&2
    FAIL_COUNT=$((FAIL_COUNT + 1))
  fi
}

init_repo() {
  local dir="$1"
  mkdir -p "$dir"
  git -C "$dir" init -q
  git -C "$dir" config user.name "Test User"
  git -C "$dir" config user.email "test@example.com"
  echo "base" > "$dir/file.txt"
  git -C "$dir" add file.txt
  git -C "$dir" commit -q -m "chore: initial commit"
}

commit_with_msg() {
  local dir="$1"
  local msg="$2"
  echo "$RANDOM-$RANDOM" >> "$dir/file.txt"
  git -C "$dir" add file.txt
  git -C "$dir" commit -q -F - <<< "$msg"
}

# --- Positive tests (guard must fail) ---
R1="$TMP_DIR/pos-claude-trailer"
init_repo "$R1"
commit_with_msg "$R1" $'feat: add thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>'
assert_guard_fails "Claude Co-Authored-By trailer" "$R1" "HEAD~1..HEAD"

R2="$TMP_DIR/pos-cursor-trailer"
init_repo "$R2"
commit_with_msg "$R2" $'feat: add thing\n\nCo-authored-by: Cursor <cursoragent@cursor.com>'
assert_guard_fails "Cursor Co-authored-by trailer" "$R2" "HEAD~1..HEAD"

R3="$TMP_DIR/pos-made-with"
init_repo "$R3"
commit_with_msg "$R3" $'feat: add thing\n\nMade-with: Cursor'
assert_guard_fails "Made-with: Cursor trailer" "$R3" "HEAD~1..HEAD"

R4="$TMP_DIR/pos-case-variants"
init_repo "$R4"
commit_with_msg "$R4" $'feat: lower\n\nco-authored-by: claude sonnet <bot@example.com>'
assert_guard_fails "lowercase trailer variant" "$R4" "HEAD~1..HEAD"
commit_with_msg "$R4" $'feat: upper\n\nMADE-WITH: CURSOR'
assert_guard_fails "uppercase trailer variant" "$R4" "HEAD~1..HEAD"

R5="$TMP_DIR/pos-anthropic-email"
init_repo "$R5"
commit_with_msg "$R5" $'feat: anthropic email\n\nCo-authored-by: Helper <bot@anthropic.com>'
assert_guard_fails "Anthropic-only email in trailer" "$R5" "HEAD~1..HEAD"

R6="$TMP_DIR/pos-author-name"
init_repo "$R6"
echo "x" >> "$R6/file.txt"
git -C "$R6" add file.txt
GIT_AUTHOR_NAME="Claude Code" git -C "$R6" commit -q -m "feat: clean message"
assert_guard_fails "Author name Claude Code" "$R6" "HEAD~1..HEAD"

R7="$TMP_DIR/pos-committer-email"
init_repo "$R7"
echo "x" >> "$R7/file.txt"
git -C "$R7" add file.txt
GIT_COMMITTER_EMAIL="cursoragent@cursor.com" git -C "$R7" commit -q -m "feat: clean message"
assert_guard_fails "Committer email cursoragent@cursor.com" "$R7" "HEAD~1..HEAD"

R8="$TMP_DIR/pos-non-head"
init_repo "$R8"
commit_with_msg "$R8" $'feat: bad older commit\n\nCo-Authored-By: Claude <noreply@anthropic.com>'
commit_with_msg "$R8" "feat: clean head commit"
assert_guard_fails "AI trailer on non-HEAD commit in range" "$R8" "HEAD~2..HEAD"

# --- Negative tests (guard must pass) ---
RN="$TMP_DIR/neg-cases"
init_repo "$RN"
commit_with_msg "$RN" "feat: clean commit"
assert_guard_passes "clean commit" "$RN" "HEAD~1..HEAD"

commit_with_msg "$RN" $'feat: paired work\n\nCo-authored-by: Jane Doe <jane@example.com>'
assert_guard_passes "human Co-authored-by trailer" "$RN" "HEAD~1..HEAD"

commit_with_msg "$RN" $'fix: cursor position\n\nfix cursor position in the editor'
assert_guard_passes "prose mentioning cursor outside trailer" "$RN" "HEAD~1..HEAD"

assert_guard_passes "empty commit range" "$RN" "HEAD..HEAD"

# --- Near-miss tests (whole-word matching; guard must pass) ---
commit_as() {
  local dir="$1"
  shift
  echo "$RANDOM-$RANDOM" >> "$dir/file.txt"
  git -C "$dir" add file.txt
  env "$@" git -C "$dir" commit -q -m "feat: clean message"
}

RM="$TMP_DIR/near-miss"
init_repo "$RM"
commit_as "$RM" GIT_AUTHOR_NAME="Bob Precursor"
assert_guard_passes "author name Bob Precursor" "$RM" "HEAD~1..HEAD"
commit_as "$RM" GIT_AUTHOR_EMAIL="x@recursor.example.com"
assert_guard_passes "author email x@recursor.example.com" "$RM" "HEAD~1..HEAD"
commit_as "$RM" GIT_COMMITTER_NAME="Precursor"
assert_guard_passes "committer name Precursor" "$RM" "HEAD~1..HEAD"
commit_with_msg "$RM" $'feat: paired\n\nCo-authored-by: Bob Precursor <bob@example.com>'
assert_guard_passes "co-author trailer Bob Precursor" "$RM" "HEAD~1..HEAD"
commit_with_msg "$RM" $'feat: paired\n\nCo-authored-by: Bob <x@recursor.example.com>'
assert_guard_passes "co-author trailer with recursor email" "$RM" "HEAD~1..HEAD"

# --- More real cases (guard must fail) ---
RP="$TMP_DIR/pos-more"
init_repo "$RP"
commit_as "$RP" GIT_AUTHOR_NAME="Cursor Agent"
assert_guard_fails "author name Cursor Agent" "$RP" "HEAD~1..HEAD"
commit_as "$RP" GIT_AUTHOR_NAME="CLAUDE"
assert_guard_fails "author name CLAUDE (uppercase)" "$RP" "HEAD~1..HEAD"
commit_with_msg "$RP" $'feat: x\n\nCo-authored-by: Claude'
assert_guard_fails "trailer Co-authored-by: Claude without email" "$RP" "HEAD~1..HEAD"
commit_with_msg "$RP" $'feat: x\n\n  Co-Authored-By:   Claude Sonnet 5.5 <noreply@anthropic.com>'
assert_guard_fails "indented, extra-spaced Claude trailer" "$RP" "HEAD~1..HEAD"

# --- Hook tests (.githooks/commit-msg) ---
H1="$TMP_DIR/hook-strip.txt"
cat > "$H1" <<'EOF'
feat: test hook

Co-Authored-By: Claude <noreply@anthropic.com>
Co-authored-by: Cursor <cursoragent@cursor.com>
Made-with: Cursor
EOF
sh "$HOOK_SCRIPT" "$H1"
expected_h1="feat: test hook"
actual_h1="$(cat "$H1")"
if [ "$actual_h1" = "$expected_h1" ]; then
  echo "PASS [hook]: strips Claude, Cursor, Made-with and trailing blank line"
  PASS_COUNT=$((PASS_COUNT + 1))
else
  echo "FAIL [hook]: expected '$expected_h1', got '$actual_h1'" >&2
  FAIL_COUNT=$((FAIL_COUNT + 1))
fi

H2="$TMP_DIR/hook-keep-human.txt"
cat > "$H2" <<'EOF'
feat: paired work

Co-authored-by: Jane Doe <jane@example.com>
Co-Authored-By: Claude <noreply@anthropic.com>
EOF
sh "$HOOK_SCRIPT" "$H2"
expected_h2=$'feat: paired work\n\nCo-authored-by: Jane Doe <jane@example.com>'
actual_h2="$(cat "$H2")"
if [ "$actual_h2" = "$expected_h2" ]; then
  echo "PASS [hook]: keeps human co-author and strips AI trailer"
  PASS_COUNT=$((PASS_COUNT + 1))
else
  echo "FAIL [hook]: human co-author mismatch" >&2
  FAIL_COUNT=$((FAIL_COUNT + 1))
fi

H3="$TMP_DIR/hook-unrelated.txt"
printf 'feat: unrelated\n\nfix cursor position in editor\n\n' > "$H3"
cp "$H3" "$H3.orig"
sh "$HOOK_SCRIPT" "$H3"
if cmp -s "$H3" "$H3.orig"; then
  echo "PASS [hook]: unrelated message left byte-identical"
  PASS_COUNT=$((PASS_COUNT + 1))
else
  echo "FAIL [hook]: unrelated message was modified" >&2
  FAIL_COUNT=$((FAIL_COUNT + 1))
fi

H4="$TMP_DIR/hook-keep-near-miss.txt"
cat > "$H4" <<'EOF'
feat: near misses

Co-authored-by: Bob Precursor <bob@example.com>
Co-authored-by: Bob <x@recursor.example.com>
Co-authored-by: Claude
EOF
cp "$H4" "$H4.orig"
sh "$HOOK_SCRIPT" "$H4"
expected_h4=$'feat: near misses\n\nCo-authored-by: Bob Precursor <bob@example.com>\nCo-authored-by: Bob <x@recursor.example.com>'
actual_h4="$(cat "$H4")"
if [ "$actual_h4" = "$expected_h4" ]; then
  echo "PASS [hook]: keeps Precursor/recursor lines, strips bare Claude"
  PASS_COUNT=$((PASS_COUNT + 1))
else
  echo "FAIL [hook]: near-miss mismatch: '$actual_h4'" >&2
  FAIL_COUNT=$((FAIL_COUNT + 1))
fi

H5="$TMP_DIR/hook-crlf.txt"
printf 'feat: crlf\r\n\r\nCo-authored-by: Jane Doe <jane@example.com>\r\nCo-Authored-By: Claude <noreply@anthropic.com>\r\n' > "$H5"
sh "$HOOK_SCRIPT" "$H5"
printf 'feat: crlf\r\n\r\nCo-authored-by: Jane Doe <jane@example.com>\r\n' > "$H5.expected"
if cmp -s "$H5" "$H5.expected"; then
  echo "PASS [hook]: CRLF line endings preserved after stripping"
  PASS_COUNT=$((PASS_COUNT + 1))
else
  echo "FAIL [hook]: CRLF message not preserved" >&2
  FAIL_COUNT=$((FAIL_COUNT + 1))
fi

echo "Summary: $PASS_COUNT passed, $FAIL_COUNT failed"
if [ "$FAIL_COUNT" -ne 0 ]; then
  exit 1
fi
