#!/usr/bin/env python3
"""Turn downloaded quality-pack files into a pack import folder.

Usage:  python3 -I build-pack-import.py INDEX.json OUT_DIR [--full-listing]

INDEX.json lists downloaded files from a project's
"…/3. In Process Inspections/<n>. <Discipline> Inspections/<1. Issued|2. Returned>/…":
  [{"project": "AMM602", "localFile": "/tmp/p/Skid 1 C.pdf",
    "sourcePath": "4.0 - Contract Docs/…/2. Structural Inspections/2. Returned/PNL Skids/Skid 1 C.pdf"}]

The pack is the first item under "1. Issued" / "2. Returned": a folder (e.g. "PNL Skids")
or a single file. Every file is attached to its pack. With --full-listing the index is the
whole folder, so each pack's file list is refreshed too; without it (a daily run that only
brings new files) stored listings are left as they are.
OUT_DIR gets the files plus manifest.json for scripts/import-pack-dir.ts. No company data
lives in this script.
"""
import json, os, re, shutil, sys

STAGES = {"1. issued": "ISSUED", "2. returned": "RETURNED", "issued": "ISSUED", "returned": "RETURNED"}  # AMM578 has no numbers
DISCIPLINES = ["Structural", "Architectural", "Mechanical", "Electrical", "Other"]


def discipline(folder):
    s = re.sub(r"\s*inspections?\s*$", "", re.sub(r"^\s*\d+\.?\s*", "", folder), flags=re.I).strip()
    return next((d for d in DISCIPLINES if d.lower() == s.lower()), s or "Other")


def main(index_path, out, full):
    os.makedirs(out, exist_ok=True)
    packs, files, skipped = {}, [], []
    for n, r in enumerate(json.load(open(index_path))):
        parts = r["sourcePath"].split("/")
        i = next((k for k, p in enumerate(parts) if p.lower() in STAGES), None)
        if i is None or i < 1 or i + 1 >= len(parts):
            skipped.append((r["project"], r["sourcePath"], "not inside a 1. Issued / 2. Returned folder")); continue
        stage, disc = STAGES[parts[i].lower()], discipline(parts[i - 1])
        is_folder = i + 2 < len(parts)
        pack_path = "/".join(parts[: i + 2])
        code = r["project"].upper()
        p = packs.setdefault((code, pack_path), dict(project=code, discipline=disc, stage=stage, name=parts[i + 1],
                                                    kind="folder" if is_folder else "file", sourcePath=pack_path, _files=[]))
        p["_files"].append("/".join(parts[i + 2:]) if is_folder else parts[i + 1])
        name = f"{n:05d}-{re.sub(r'[^A-Za-z0-9.]+', '-', parts[-1])[-80:]}"
        shutil.copyfile(r["localFile"], os.path.join(out, name))
        files.append(dict(project=code, packSourcePath=pack_path, file=name, sourcePath=r["sourcePath"]))
    out_packs = []
    for p in packs.values():
        listing = sorted(p.pop("_files"))
        if full or p["kind"] == "file":
            p["files"], p["fileCount"] = listing[:300], len(listing)
        out_packs.append(p)
    json.dump({"packs": out_packs, "files": files}, open(os.path.join(out, "manifest.json"), "w"), indent=1, ensure_ascii=False)
    print(json.dumps({"packs": len(out_packs), "files": len(files), "skipped": skipped}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if a != "--full-listing"]
    if len(args) != 2:
        sys.exit(__doc__)
    main(args[0], args[1], "--full-listing" in sys.argv)
