#!/usr/bin/env python3
"""Turn SharePoint QC inspection files into a photo import folder.

Usage:  python3 -I extract-report-photos.py INDEX.json OUT_DIR

INDEX.json is a list of downloaded files:
  [{"project": "AMM867", "localFile": "/tmp/x/ATS 1.pdf",
    "sourcePath": "4.0 - Contract Docs/.../1. Quality Control Inspections/ATS 1.pdf"}, ...]

PDF reports: every embedded photo is extracted with the caption printed to its
right and the time stamp printed on/under it. JPG/PNG files are taken as they are.
Left out: full-page scans, header logos, small images, blank/black images (scanned
forms with a mask) and any image that repeats across 3+ reports of a project
(letterheads, signatures). Captions are copied as written, never invented.

OUT_DIR gets the images plus manifest.json in the format of scripts/import-photo-dir.ts.
Needs PyMuPDF (pip install pymupdf). No company data lives in this script.
"""
import collections, hashlib, json, os, re, sys

import pymupdf

QC_FOLDER = "1. Quality Control Inspections/"
CTRL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def clean(s):
    return re.sub(r"\s+", " ", CTRL.sub("", s or "")).strip()


def is_dark(data):
    try:
        pm = pymupdf.Pixmap(data)
        if pm.alpha:
            pm = pymupdf.Pixmap(pm, 0)
        if pm.n > 1:
            pm = pymupdf.Pixmap(pymupdf.csGRAY, pm)
        if pm.width > 64:
            pm = pymupdf.Pixmap(pm, 64, 64, None)
        s = pm.samples
        return sum(s) / len(s) < 25
    except Exception:
        return False


def component(project_rel_sub, stem, direct):
    if direct:
        m = re.search(r"Module[- ]([A-Z])\b", project_rel_sub, re.I)
        return f"Module {m.group(1).upper()}" if m else (stem if stem.lower().startswith("frame") else None)
    # Reports named after a unit ("ATS 7", "Skid DB 4", "Portus Skid B NO 1") name the component;
    # dated or inspector-prefixed reports ("HB 10.08.26 …", "2026.05.14-…") do not.
    if re.match(r"^(\d|HB\b|HB QC|LN QC|AMM|QAMM|Factory)", stem):
        m = re.search(r"Module[- ]([A-Z])\b", f"{project_rel_sub} {stem}", re.I)
        return f"Module {m.group(1).upper()}" if m else None
    return re.sub(r"^LN ", "", stem).replace("_", "")[:200]


def main(index_path, out):
    rows, skipped = [], []
    os.makedirs(out, exist_ok=True)
    for r in json.load(open(index_path)):
        rel = r["sourcePath"].split(QC_FOLDER, 1)[-1]
        sub, _, fname = rel.rpartition("/")
        stem, ext = (fname.rsplit(".", 1) + [""])[:2]
        ext = ext.lower()
        base = dict(project=r["project"].upper(), rel=rel, sub=sub, stem=stem, source=r["sourcePath"])
        if ext in ("jpg", "jpeg", "png"):
            data = open(r["localFile"], "rb").read()
            if is_dark(data):
                skipped.append((r["project"], rel, "blank image")); continue
            h = hashlib.sha256(data).hexdigest()
            name = f'{base["project"]}-{re.sub(r"[^A-Za-z0-9]+", "-", rel)[:80]}-{h[:10]}.{ext}'
            open(os.path.join(out, name), "wb").write(data)
            rows.append(dict(base, file=name, sha=h, page=None, caption="", stamp="", direct=True)); continue
        if ext != "pdf":
            skipped.append((r["project"], rel, "not a PDF or image")); continue
        try:
            doc = pymupdf.open(r["localFile"])
        except Exception as e:
            skipped.append((r["project"], rel, f"could not open: {e}")); continue
        n0 = len(rows)
        for pno, page in enumerate(doc, 1):
            parea = page.rect.width * page.rect.height
            blocks = [b for b in page.get_text("blocks") if b[6] == 0]
            for info in page.get_image_info(xrefs=True):
                x, bb = info["xref"], pymupdf.Rect(info["bbox"])
                if x == 0 or bb.width < 80 or bb.height < 80: continue
                if bb.width * bb.height > 0.8 * parea: continue      # full-page scan
                if pno == 1 and bb.width > bb.height * 2: continue    # header logo
                try:
                    img = doc.extract_image(x)
                except Exception:
                    continue
                if img["width"] < 300 or img["height"] < 200 or is_dark(img["image"]): continue
                right = [b for b in blocks if b[0] >= bb.x1 - 5 and b[1] < bb.y1 - 5 and b[3] > bb.y0 + 2]
                below = [b for b in blocks if bb.y0 <= b[1] < bb.y1 + 40 and b[0] < bb.x1 and b[2] > bb.x0 and b[0] >= bb.x0 - 5]
                cap = clean(" ".join(b[4] for b in sorted(right, key=lambda b: b[1])))
                stamp = " ".join(dict.fromkeys(clean(" ".join(b[4] for b in below)).split(" ")))
                h = hashlib.sha256(img["image"]).hexdigest()
                name = f'{base["project"]}-{re.sub(r"[^A-Za-z0-9]+", "-", stem)[:60].strip("-")}-p{pno}-{h[:10]}.{img["ext"]}'
                open(os.path.join(out, name), "wb").write(img["image"])
                rows.append(dict(base, file=name, sha=h, page=pno, caption=cap, stamp=stamp, direct=False))
        if len(rows) == n0:
            skipped.append((r["project"], rel, "no photos in the report"))

    reports = collections.defaultdict(set)
    for x in rows:
        reports[(x["project"], x["sha"])].add(x["rel"])
    repeated = {k for k, v in reports.items() if len(v) >= 3}

    photos = []
    for x in rows:
        if (x["project"], x["sha"]) in repeated:
            os.remove(os.path.join(out, x["file"])); continue
        if x["direct"]:
            folder = x["sub"].replace("/", " / ") or "Photos"
            cap = f'{x["sub"].replace("/", " – ")}, {x["stem"]}'.strip(", ")
            desc = f'Photo file "{x["rel"]}" in the project\'s Quality Control Inspections folder.'
        else:
            folder = (x["sub"].replace("/", " / ") + " — " + x["stem"]) if x["sub"] else x["stem"]
            cap = x["caption"]
            desc = f'From report "{x["rel"].split("/")[-1]}", page {x["page"]}.'
            if x["stamp"]: desc += f' Time stamp on the photo: {x["stamp"]}.'
            desc += " Caption copied as written on the report." if cap else " The report has no caption next to this photo."
            if not cap: cap = f'{x["stem"]} — page {x["page"]} photo'
        text = f'{cap} {x["stem"]}'.lower()
        cat = "Weld visual inspection" if "weld" in text else ("Painting & coating" if "paint" in text else "General quality evidence")
        photos.append(dict(project=x["project"], file=x["file"], caption=cap[:300], description=desc, category=cat,
                           componentRef=component(x["sub"], x["stem"], x["direct"]),
                           tags=["SharePoint report", folder[:60]], source=x["source"]))
    json.dump({"photos": photos}, open(os.path.join(out, "manifest.json"), "w"), indent=1, ensure_ascii=False)
    print(json.dumps({"photos": len(photos), "byProject": collections.Counter(p["project"] for p in photos),
                      "repeatedImagesLeftOut": len(repeated), "skipped": skipped}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
