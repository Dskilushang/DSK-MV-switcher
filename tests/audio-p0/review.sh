#!/usr/bin/env bash
# A second, read-only Actions runner pulls the published archives from GitHub.
set -euo pipefail
: "${RUNNER_TEMP:?}" "${BENCH_RUN:?}" "${BENCH_ID:?}" "${BENCH_SHA:?}" "${BENCH_ZIP:?}"
repo="repos/$GITHUB_REPOSITORY"
fetch() {
  local id=$1 sha=$2 target=$3
  gh api "$repo/actions/artifacts/$id/zip" > "$RUNNER_TEMP/$target.zip"
  printf '%s  %s\n' "$sha" "$RUNNER_TEMP/$target.zip" | sha256sum -c
  unzip -q "$RUNNER_TEMP/$target.zip" -d "$RUNNER_TEMP/$target"
  echo "::notice title=ZIP $target::ID=$id sha256=$sha"
}
gh api "$repo/actions/artifacts/$BENCH_ID" | jq -e --arg rev "$BENCH_SHA" --arg run "$BENCH_RUN" \
  --arg sha "$BENCH_ZIP" '.expired==false and .workflow_run.head_sha==$rev and (.workflow_run.id|tostring)==$run and .digest==("sha256:"+$sha)'
fetch "$BENCH_ID" "$BENCH_ZIP" bench
fetch 16889096887 b705ba36a6eb09bda86778f4cc71a8e2098f2d5b7b15576553e845f49ea66203 initial
fetch 16888253968 e0bc55feb4d433c3de2150e1b1ba14445bdf8d7d286292fd9f445a5221b4dbb9 compilation
cd "$RUNNER_TEMP/bench"
sha256sum -c SHA256SUMS.txt > "$RUNNER_TEMP/hashes.log" 2>&1 || {
  echo "::error title=Empreinte interne::$(grep -v ': OK$' "$RUNNER_TEMP/hashes.log" | head -c 1000 | tr '\n' ' ')"
  exit 1
}
cmp proof/receipt.json ../compilation/dsk-build.json
cmp proof/APK.sha256 ../compilation/SHA256SUMS.txt
cmp <(cut -d' ' -f1 proof/APK.sha256) android/installed.sha256
echo "::notice title=Fichiers relus::$(wc -l < SHA256SUMS.txt) empreintes internes vérifiées, même APK"
