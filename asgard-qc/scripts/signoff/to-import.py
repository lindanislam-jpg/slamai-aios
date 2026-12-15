#!/usr/bin/env python3
"""Turn check_signoffs.py output into the SIGNOFF_IMPORT payload.

Usage: to-import.py OUT_DIR RESULTS.json [RESULTS.json ...]
Writes OUT_DIR/signoff.json and prints the env values to set:
  SIGNOFF_IMPORT_GZ (split into _GZ_2.. if large) and SIGNOFF_IMPORT_SHA256.
Only sha256, page numbers, role names and ink measurements go in the payload:
no file names, paths or images.
"""
import base64
import gzip
import hashlib
import json
import os
import sys


def main(argv):
    if len(argv) < 3:
        print(__doc__)
        return 2
    out_dir = argv[1]
    os.makedirs(out_dir, exist_ok=True)
    items = {}
    method = None
    for p in argv[2:]:
        d = json.load(open(p))
        method = d["method"]
        for f in d["files"]:
            rows = []
            for b in f["blocks"]:
                for r in b["rows"]:
                    rows.append({"page": b["page"], "role": r["role"], "signature": r["signature"],
                                 "date": r["date"], "hasDateBox": bool(r["has_date_box"])})
            items[f["sha256"]] = {"sha256": f["sha256"], "method": d["method"], "status": f["status"],
                                  "pages": f["pages"], "gaps": f["gaps"], "rows": rows}
    arr = sorted(items.values(), key=lambda x: x["sha256"])
    raw = json.dumps(arr, separators=(",", ":")).encode()
    gz = base64.b64encode(gzip.compress(raw, 9)).decode()
    sha = hashlib.sha256(raw).hexdigest()
    with open(os.path.join(out_dir, "signoff.json"), "wb") as f:
        f.write(raw)
    parts = [gz[i:i + 60000] for i in range(0, len(gz), 60000)]
    env = {"SIGNOFF_IMPORT_SHA256": sha}
    for i, part in enumerate(parts):
        env["SIGNOFF_IMPORT_GZ" + ("" if i == 0 else f"_{i + 1}")] = part
    with open(os.path.join(out_dir, "env.json"), "w") as f:
        json.dump(env, f)
    from collections import Counter
    print(f"{len(arr)} files ({method}):", dict(Counter(x["status"] for x in arr)),
          f"payload {len(gz)} chars in {len(parts)} part(s); env values in {out_dir}/env.json")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
