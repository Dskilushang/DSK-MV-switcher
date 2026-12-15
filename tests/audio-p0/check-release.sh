#!/usr/bin/env bash
# Reacquire the public, already signed package. Never compile/sign a substitute.
set -euo pipefail
: "${TESTED_RUN:?}" "${TESTED_COMMIT:?}" "${TRIAL_APK:?}" "${RUNNER_TEMP:?}"
fix=712d16b9649fbf8faa50bf8ff0c39d5ee6d42526
proof="$RUNNER_TEMP/results/proof"
mkdir -p "$proof"
exec > >(tee "$proof/check.log") 2>&1

test "$(git rev-parse "$TESTED_COMMIT^")" = "$fix"
git merge-base --is-ancestor "$fix" "$TESTED_COMMIT"
test "$(git rev-list --count "$fix..$TESTED_COMMIT")" = 1
test "$(git diff --name-only "$fix" "$TESTED_COMMIT")" = .github/workflows/build-apk.yml
git diff --exit-code "$fix" "$TESTED_COMMIT" -- . ':!.github/workflows/build-apk.yml'
git diff "$fix" "$TESTED_COMMIT" > "$proof/unique.diff"
git diff --numstat "$fix" "$TESTED_COMMIT"
for c in "$fix" "$TESTED_COMMIT"; do
  git show -s --format='commit %H tree %T parent %P' "$c"
  git ls-tree "$c" src native tests
done
git diff --exit-code "$TESTED_COMMIT" HEAD -- . ':!.github/workflows/build-apk.yml' ':!tests/audio-p0'
repo="repos/$GITHUB_REPOSITORY"
gh api "$repo/actions/runs/$TESTED_RUN" --jq '{id, head_sha, head_branch, status, event, conclusion, run_attempt, html_url}' > "$proof/build.json"
jq -e --arg c "$TESTED_COMMIT" '.head_sha==$c and .conclusion=="success" and .run_attempt==1' "$proof/build.json"
gh api "$repo/actions/runs/$TESTED_RUN/artifacts" --jq '[.artifacts[] | {id, name, size_in_bytes, digest, expired, expires_at}]' > "$proof/artifacts.json"
jq -e 'any(.[]; .id==16888229047 and .expired==false)' "$proof/artifacts.json"
gh api "$repo/actions/artifacts/16888229047/zip" > "$RUNNER_TEMP/install.zip"
printf '%s  %s\n' 24fcc3d9e81a52c7c7451d1216659326bd42ba82504db4c2db519964a27a9b55 "$RUNNER_TEMP/install.zip" | sha256sum -c
test "$(unzip -Z1 "$RUNNER_TEMP/install.zip")" = "$TRIAL_APK"
unzip -p "$RUNNER_TEMP/install.zip" "$TRIAL_APK" > "$TRIAL_APK"
printf '%s  %s\n' 8f59d678b41eae5e25f58020db3ca452549ffc57c1e12074ddf9d11ff98c3490 "$TRIAL_APK" | sha256sum -c
sha256sum "$TRIAL_APK" > "$proof/APK.sha256"
gh attestation verify "$TRIAL_APK" -R "$GITHUB_REPOSITORY" --source-digest "$TESTED_COMMIT" \
  --deny-self-hosted-runners --signer-workflow "$GITHUB_REPOSITORY/.github/workflows/build-apk.yml"
"$ANDROID_HOME/build-tools/34.0.0/apksigner" verify --verbose "$TRIAL_APK"
unzip -p "$TRIAL_APK" assets/dsk-build.json > "$proof/receipt.json"
python3 - <<'PY'
import hashlib, json, os, subprocess, zipfile
sha = os.environ['TESTED_COMMIT']
with zipfile.ZipFile(os.environ['TRIAL_APK']) as apk:
    receipt = json.loads(apk.read('assets/dsk-build.json'))
    assert receipt['commit'] == sha and receipt['runId'] == os.environ['TESTED_RUN']
    assert receipt['tree'] == subprocess.check_output(['git', 'rev-parse', sha+'^{tree}'], text=True).strip()
    for path, expected in receipt['sources'].items():
        data = subprocess.check_output(['git', 'show', sha + ':' + path])
        assert hashlib.sha256(data).hexdigest() == expected, path
    for path, expected in receipt['web'].items():
        assert hashlib.sha256(apk.read('assets/public/' + path)).hexdigest() == expected, path
    assert len(receipt['sources']) == 39 and len(receipt['web']) == 3
    print('::notice title=Comparaison Git et APK::parent direct 712d16b, seul le workflow diffère ; 39 sources et 3 ressources web vérifiées ; APK ' + sha)
PY
