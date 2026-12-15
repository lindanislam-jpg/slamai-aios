#!/bin/bash
# Import a photo folder (made by extract-report-photos.py) or a quality-pack file
# folder (made by build-pack-import.py) into the live app.
#
#   bash asgard-qc/scripts/photos/deploy-photo-import.sh /path/to/.photo-import
#   bash asgard-qc/scripts/photos/deploy-photo-import.sh /path/to/.pack-import .pack-import
#
# Photos are company data and the repository is public, so they never go into git.
# Each batch (≤450 items, ≤150 MB) is sent in a one-off Vercel CLI deployment whose
# build runs scripts/import-photo-dir.ts or scripts/import-pack-dir.ts; that deployment is deleted right after, and
# production is then rebuilt from git. Duplicates (same file in the same project)
# are skipped by the app, so re-running is safe. Photos arrive as "Pending review".
#
# Needs: run from inside the repository checkout; network access to api.vercel.com
# (the environment injects the token — "dummy" is replaced by the proxy); python3; npx.
set -uo pipefail
shopt -s nullglob
SRC=${1:?import folder}
TARGET=${2:-.photo-import}
case $TARGET in .photo-import|.pack-import) ;; *) echo "Second argument must be .photo-import or .pack-import"; exit 1;; esac
[ -f "$SRC/manifest.json" ] || { echo "No manifest.json in $SRC"; exit 1; }
T=team_VNznDFbiuZMppKEOFUDaZgZ0; P=prj_yocqmhg1IaaJ816vnfIt2PLRuVSi; H="Authorization: Bearer dummy"
REPO=$(git rev-parse --show-toplevel); BRANCH=$(git rev-parse --abbrev-ref HEAD)
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
api() { curl -s "$@" -H "$H"; }
state() { api "https://api.vercel.com/v13/deployments/$1?teamId=$T" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("readyState",""))'; }
wait_ready() { local s; for _ in $(seq 1 360); do s=$(state "$1"); case $s in READY|ERROR|CANCELED) echo "$s"; return;; esac; sleep 10; done; echo TIMEOUT; }

# split the manifest into batches
python3 -I - "$SRC" "$WORK" <<'PY'
import json, os, sys
src, work = sys.argv[1:]
m = json.load(open(f"{src}/manifest.json"))
key = "photos" if "photos" in m else "files"
items, rest = m.get(key, []), {k: v for k, v in m.items() if k != key}
batches, cur, size = [], [], 0
for it in items:
    b = os.path.getsize(f"{src}/{it['file']}")
    if cur and (len(cur) >= 450 or size + b > 150 * 2**20):
        batches.append(cur); cur, size = [], 0
    cur.append(it); size += b
if cur or rest.get("packs"): batches.append(cur)
for n, batch in enumerate(batches, 1):
    d = f"{work}/b{n:02d}"; os.makedirs(d)
    for it in batch: os.link(f"{src}/{it['file']}", f"{d}/{it['file']}")
    json.dump({**rest, key: batch}, open(f"{d}/manifest.json", "w"), ensure_ascii=False)
print(f"{len(items)} {key} in {len(batches)} batch(es)")
PY

FAILED=0
for B in "$WORK"/b*; do
  D="$WORK/deploy"; rm -rf "$D"; mkdir -p "$D/.vercel"
  git -C "$REPO" archive HEAD asgard-qc | tar -x -C "$D"
  cp -al "$B" "$D/asgard-qc/$TARGET"
  sed -i "/^\\${TARGET}\/\$/d" "$D/asgard-qc/.gitignore"
  printf '{"orgId":"%s","projectId":"%s"}' "$T" "$P" > "$D/.vercel/project.json"
  URL=$(cd "$D" && npx -y vercel@49.2.0 deploy --prod --yes --token dummy --no-wait 2>"$WORK/cli.err" | tail -1)
  ID=$(api "https://api.vercel.com/v13/deployments/${URL#https://}?teamId=$T" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("id",""))')
  if [ -z "$ID" ]; then echo "$(basename "$B"): upload failed"; tail -5 "$WORK/cli.err"; FAILED=1; break; fi
  S=$(wait_ready "$ID")
  echo "$(basename "$B"): $S"
  api "https://api.vercel.com/v3/deployments/$ID/events?teamId=$T&limit=-1" | python3 -c 'import sys,json
for e in json.load(sys.stdin):
  t=(e.get("payload") or {}).get("text") or e.get("text") or ""
  if "Photo import" in t or "Pack" in t or "pack import" in t or "not found" in t: print("  " + t[:400])'
  api -X DELETE "https://api.vercel.com/v13/deployments/$ID?teamId=$T" -o /dev/null -w "  one-off deployment deleted (%{http_code})\n"
  rm -rf "$D"
  [ "$S" = READY ] || { FAILED=1; break; }
done

# put production back on the normal build from git
ID=$(api -X POST "https://api.vercel.com/v13/deployments?teamId=$T&forceNew=1" -H "Content-Type: application/json" \
  -d "{\"name\":\"asgard-qc\",\"project\":\"$P\",\"target\":\"production\",\"gitSource\":{\"type\":\"github\",\"org\":\"lindanislam-jpg\",\"repo\":\"slamai-aios\",\"ref\":\"$BRANCH\"}}" \
  | python3 -c 'import sys,json;print(json.load(sys.stdin).get("id",""))')
S=$(wait_ready "$ID")
ALIAS=$(api "https://api.vercel.com/v4/aliases/asgard-qc.vercel.app?teamId=$T" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("deploymentId",""))')
echo "git rebuild $ID: $S; asgard-qc.vercel.app -> $ALIAS"
[ "$ALIAS" = "$ID" ] || { echo "WARNING: production is not on the git build"; FAILED=1; }
exit $FAILED
