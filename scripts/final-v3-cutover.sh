#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."

stop() { printf 'STOP: %s\n' "$*" >&2; exit 1; }
confirm() {
  local answer
  printf '\n%s Type YES: ' "$1" >/dev/tty
  read -r answer </dev/tty
  [[ "$answer" == YES ]] || stop "Confirmation declined."
}

for tool in git node firebase jq; do
  command -v "$tool" >/dev/null || stop "Missing $tool"
done
[[ "$(node -p 'process.versions.node.split(".")[0]')" == 24 ]] || stop "Use Node 24."
[[ -z "${FIRESTORE_EMULATOR_HOST:-}${FIREBASE_AUTH_EMULATOR_HOST:-}" ]] || stop "Unset emulator hosts."
project=mentor-mentee-mvp
release=$(git rev-parse HEAD)
check_release() {
  local remote
  [[ "$(git branch --show-current)" == main &&
     "$(git rev-parse HEAD)" == "$release" &&
     "$(git rev-parse refs/remotes/origin/main)" == "$release" ]] ||
    stop "Local main must match origin/main."
  remote=$(git ls-remote --exit-code origin refs/heads/main)
  [[ "${remote%%[[:space:]]*}" == "$release" ]] || stop "Remote main changed. Synchronize first."
  git diff --quiet HEAD -- || stop "Tracked files differ from the reviewed release."
  jq -e --arg p "$project" '.projects.default == $p' .firebaserc >/dev/null
  jq -e '.firestore.rules == "firestore.rules"' firebase.json >/dev/null
}

backup() {
  local output
  output=$(node scripts/migration-recovery.mjs --live --backup)
  printf '%s\n' "$output"
  BACKUP=$(printf '%s\n' "$output" | sed -n 's/^Backup complete: \(.*\) ([0-9].*/\1/p')
  [[ -n "$BACKUP" && -f "$BACKUP/manifest.json" ]] || stop "Missing backup manifest."
  jq -e --arg p "$project" '.project == $p and .database == "(default)"' \
    "$BACKUP/manifest.json" >/dev/null
}
preview() {
  node scripts/backfill-invitation-receipt.mjs --live --backup "$BACKUP" --dry-run
}

check_release
printf 'Production project %s, main %s\n' "$project" "$release"
confirm "Confirm approvals, all workers, schedules, imports, privileged writers and pushes are paused, legacy dispatch is disabled, no unresolved sends remain, and read-only rules may be deployed."

# Never reopen writes automatically after a failure.
trap 'echo "Cutover incomplete. Keep writers paused, retain backups and verify active rules before resuming." >&2' EXIT
if pause_status=$(node scripts/v3-read-only-rules.mjs --verify-live 2>&1); then
  printf '%s\n' "$pause_status"
else
  [[ "$pause_status" == *"Deployed rules do not match the expected release."* ]] || stop "$pause_status"
  handoff=$(mktemp -d "$PWD/.v3-handoff.XXXXXX")
  node scripts/v3-read-only-rules.mjs > "$handoff/firestore.rules"
  [[ -s "$handoff/firestore.rules" ]] || stop "Missing read-only rules."
  printf '%s\n' '{"firestore":{"rules":"firestore.rules"}}' > "$handoff/firebase.json"
  check_release
  firebase deploy --config "$handoff/firebase.json" --only firestore:rules --project "$project"
  node scripts/v3-read-only-rules.mjs --verify-live
fi

backup
plan=$(preview)
printf '%s\n' "$plan" | jq -e --arg p "$project" '
  select(.target == $p and
    ((.additions == 1 and (.confirmation | test("^[a-f0-9]{64}$"))) or
     (.additions == 0 and .verified == true)))'

if [[ "$(jq -r '.additions' <<< "$plan")" == 1 ]]; then
  sha=$(jq -er '.confirmation' <<< "$plan")
  confirm "Approve exactly one additive receipt backfill for $sha while all writers remain paused?"
  check_release
  node scripts/v3-read-only-rules.mjs --verify-live
  node scripts/backfill-invitation-receipt.mjs --live --backup "$BACKUP" \
    --confirm "$sha" --writers-paused |
    jq -e --arg p "$project" 'select(.target == $p and .applied == true and .additions == 1)'
  backup
fi

preview | jq -e --arg p "$project" 'select(.target == $p and .verified == true and .additions == 0)'
node scripts/mentor-invitations.mjs --live --invitation 3oeoFhhcnJvQpzU95M8v |
  jq -e 'select(.source == "invitations" and .dispatchable == false and
    .state == "sent" and .messageId != null and .sentAt != null)
    | {id,source,dispatchable,state,sentAt}'

confirm "Hosted read journeys and audience isolation verified. Restore final rules and reopen client writes?"
check_release
node scripts/v3-read-only-rules.mjs --verify-live
firebase deploy --only firestore:rules --project "$project"
node scripts/v3-read-only-rules.mjs --verify-final
trap - EXIT
echo "Final rules verified. Retain all backups. After access checks, resume approved writers and one canonical worker."
