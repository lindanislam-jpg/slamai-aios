#!/usr/bin/env python3
"""
Sign-off gap check for scanned ASGARD QC packs (QF 6.42 family).

Flag-only review aid. It looks at the "Final QC Release of Section" block
(Factory Manager / Quality Control / Quality Manager ... Signature rows) and
measures whether there is handwriting in each signature box and each "Date:"
box. It never decides that a pack is accepted, released or rejected: a
person looks at every flag.

Runs locally (pdftoppm + Tesseract OCR + OpenCV). No file leaves the machine.

Usage:
  check_signoffs.py OUT.json PDF [PDF ...]
  check_signoffs.py OUT.json --list FILE_WITH_ONE_PDF_PATH_PER_LINE

Output JSON: {"method": "...", "files": [{path, sha256, pages, status,
               blocks: [{page, rows: [{role, signature, date}]}], gaps: [...]}]}
  status: "ok"         every row found has a signature (and a date where the
                       form has a Date box)
          "gaps"       at least one row looks empty -> a person checks it
          "no_block"   no sign-off block found (other form type, drawing,
                       photo, unreadable scan) -> not checked
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile

# One thread per Tesseract process: its OpenMP threads thrash badly when
# several pages are read in parallel.
os.environ.setdefault("OMP_THREAD_LIMIT", "1")

import cv2
import numpy as np

METHOD = "ocr-ink-v3"
DPI = 150

# Words that, together with "signature", name the person signing.
ROLE_WORDS = [
    ("factory", "Factory Manager"),
    ("production", "Production Manager"),
    ("manufacturing", "Manufacturing Manager"),
    ("rwc", "RWC"),
    ("quality control", "Quality Control"),
    ("qc manager", "QC Manager"),
    ("quality manager", "Quality Manager"),
    ("operative", "Operative"),
    ("contractor", "Contractor"),
    ("painter", "Painter"),
    ("client", "Client"),
]


def sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def render(pdf: str, outdir: str) -> list[str]:
    subprocess.run(
        ["pdftoppm", "-r", str(DPI), "-png", pdf, os.path.join(outdir, "pg")],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=180,
    )
    files = [f for f in os.listdir(outdir) if f.startswith("pg") and f.endswith(".png") and "_ocr" not in f]
    files.sort(key=lambda f: int(re.sub(r"\D", "", f) or 0))
    return [os.path.join(outdir, f) for f in files]


def ocr_words(img_path: str, bgr: np.ndarray) -> list[dict]:
    # Black print on the blue label cells is hard for OCR: paint every
    # non-dark pixel white so only the print (and handwriting) is left.
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    clean = np.where(gray < 95, 0, 255).astype(np.uint8)
    pre = img_path[:-4] + "_ocr.png"
    cv2.imwrite(pre, clean)
    out = subprocess.run(
        ["tesseract", pre, "-", "--psm", "11", "tsv"],
        check=True, capture_output=True, text=True, timeout=120,
    ).stdout
    words = []
    for line in out.splitlines()[1:]:
        p = line.split("\t")
        if len(p) < 12 or not p[11].strip():
            continue
        try:
            conf = float(p[10])
        except ValueError:
            continue
        x, y, w, h = map(int, p[6:10])
        words.append({"text": p[11].strip(), "x": x, "y": y, "w": w, "h": h, "conf": conf})
    return words


def blue_mask(bgr: np.ndarray) -> np.ndarray:
    b, g, r = [bgr[:, :, i].astype(int) for i in range(3)]
    # the label cells are a light/mid blue: blue clearly above red
    return ((b - r) > 35) & (b > 120)


def ink_mask(bgr: np.ndarray, thresh: int = 150) -> np.ndarray:
    """Pen/pencil marks darker than `thresh`, with long straight grid lines removed."""
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    dark = (gray < thresh).astype(np.uint8) * 255
    # remove long horizontal / vertical rules (table grid, underlines)
    h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (60, 1))
    v_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, 45))
    lines = cv2.morphologyEx(dark, cv2.MORPH_OPEN, h_kernel) | cv2.morphologyEx(dark, cv2.MORPH_OPEN, v_kernel)
    lines = cv2.dilate(lines, np.ones((5, 5), np.uint8))
    return (dark > 0) & ~(lines > 0)


def run_extent(mask_row: np.ndarray, start: int, step: int, limit: int) -> int:
    """Walk from start while mask is true (allowing small gaps); return last true index."""
    i, last, gap = start, start, 0
    while 0 <= i < limit:
        if mask_row[i]:
            last, gap = i, 0
        else:
            gap += 1
            if gap > 6:
                break
        i += step
    return last


def ink_amount(ink: np.ndarray, x0: int, y0: int, x1: int, y1: int, ignore: list[tuple] = (), parts: bool = False):
    """Share of the box covered by ink; with parts=True also the number of
    separate marks (a date or signature is several, a struck-through line one)."""
    if x1 - x0 < 10 or y1 - y0 < 8:
        return (0.0, 0) if parts else 0.0
    region = ink[y0:y1, x0:x1].copy()
    for (ix0, iy0, ix1, iy1) in ignore:  # printed words such as "Date:"
        ax0, ay0 = max(ix0 - x0 - 3, 0), max(iy0 - y0 - 3, 0)
        ax1, ay1 = min(ix1 - x0 + 3, region.shape[1]), min(iy1 - y0 + 3, region.shape[0])
        if ax1 > ax0 and ay1 > ay0:
            region[ay0:ay1, ax0:ax1] = False
    # drop speckle: keep connected components of a reasonable size
    n, lab, stats, _ = cv2.connectedComponentsWithStats(region.astype(np.uint8), 8)
    keep, count = 0, 0
    for k in range(1, n):
        if stats[k, cv2.CC_STAT_AREA] >= 12:
            keep += stats[k, cv2.CC_STAT_AREA]
            count += 1
    frac = float(keep) / float(region.size)
    return (frac, count) if parts else frac


def role_of(text: str) -> str | None:
    t = text.lower()
    for key, name in ROLE_WORDS:
        if key in t:
            return name
    return None


def group_lines(words: list[dict]) -> list[list[dict]]:
    words = sorted(words, key=lambda w: (w["y"] + w["h"] / 2, w["x"]))
    lines: list[list[dict]] = []
    for w in words:
        cy = w["y"] + w["h"] / 2
        for ln in lines:
            ly = sum(v["y"] + v["h"] / 2 for v in ln) / len(ln)
            if abs(ly - cy) < 12:
                ln.append(w)
                break
        else:
            lines.append([w])
    return [sorted(ln, key=lambda v: v["x"]) for ln in lines]


# "Signature" labels only: "Sign:" column headings and "Fabricator Sign & Date"
# rows inside the checklists are not the release block.
SIG_RE = re.compile(r"signat", re.I)
DATE_RE = re.compile(r"^date", re.I)

# Share of the box covered by ink (measured on 2,300 real boxes):
#   signed  >= 0.02 dark ink, or >= 0.03 counting faint / light-blue pen
#   empty   < 0.006 dark and < 0.012 faint
#   between = "unclear": a line struck through the row, "N/A", a stroke
#             spilling in from the row above, or a very faint mark.
SIGNED_DARK, SIGNED_FAINT = 0.02, 0.03
EMPTY_DARK, EMPTY_FAINT = 0.006, 0.012


def box_state(dark: float, faint: float, marks: int = 0) -> str:
    if dark >= SIGNED_DARK or faint >= SIGNED_FAINT:
        return "ok"
    # a short date or "N/A": little ink, but several separate marks
    if max(dark, faint) >= 0.008 and marks >= 4:
        return "ok"
    if dark < EMPTY_DARK and faint < EMPTY_FAINT:
        return "empty"
    return "unclear"


def faint_threshold(bgr: np.ndarray, blue: np.ndarray) -> int:
    """Paper is near-white; anything clearly darker than the paper counts as faint ink."""
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    paper = float(np.median(gray[~blue])) if (~blue).any() else 245.0
    return int(max(150, min(205, paper - 45)))


def check_page(img_path: str) -> list[dict]:
    bgr = cv2.imread(img_path)
    if bgr is None:
        return []
    H, W = bgr.shape[:2]
    words = ocr_words(img_path, bgr)
    blue = blue_mask(bgr)
    ink = ink_mask(bgr)
    # only the printed blue label cells, not thin blue-pen strokes
    cells = cv2.morphologyEx(blue.astype(np.uint8), cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (25, 15))) > 0
    faint = ink_mask(bgr, faint_threshold(bgr, cells)) & ~cells
    dark = (cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY) < 150).astype(np.uint8) * 255
    hrules = cv2.morphologyEx(dark, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (100, 1))) > 0
    rows = []
    for ln in group_lines(words):
        text = " ".join(w["text"] for w in ln)
        sig_words = [w for w in ln if SIG_RE.search(w["text"])]
        if not sig_words:
            continue
        sw = sig_words[0]
        label_words = [w for w in ln if w["x"] < sw["x"] and sw["x"] - w["x"] < 400]
        text = " ".join(w["text"] for w in label_words + [sw])
        role = role_of(text) or "Unreadable label"
        cy = sw["y"] + sw["h"] // 2
        # right edge of the blue label cell
        right = run_extent(blue[cy], sw["x"] + sw["w"], 1, W)
        # row band: the printed horizontal rules just above / below the label,
        # measured in the white box to the right of the label cell
        c0, c1 = min(right + 15, W - 1), min(right + 260, W)
        prof = np.where(hrules[:, c0:c1].mean(axis=1) > 0.5)[0]
        above = prof[prof < cy - 8]
        below = prof[prof > cy + 8]
        top = int(above.max()) if len(above) and cy - above.max() < 160 else cy - 30
        bot = int(below.min()) if len(below) and below.min() - cy < 160 else cy + 30
        # right edge of the table: last long vertical dark line on this row band
        gray = cv2.cvtColor(bgr[top:bot, :], cv2.COLOR_BGR2GRAY)
        dark_cols = ((gray < 150).mean(axis=0) > 0.7)
        cand = np.where(dark_cols[right + 40:])[0]
        table_right = right + 40 + int(cand[-1]) if len(cand) else min(right + 900, W - 1)
        y0, y1 = top + 4, bot - 4
        x0, x1 = right + 6, table_right - 4
        # a "Date:" word inside the row splits signature / date boxes; some
        # forms instead have one "Sign: | Date:" heading row above the rows
        date_words = [w for w in words if DATE_RE.match(w["text"]) and x0 < w["x"] < x1
                      and top - 12 <= w["y"] + w["h"] // 2 <= bot]
        heading = False
        if not date_words:
            date_words = [w for w in words if DATE_RE.match(w["text"]) and x0 < w["x"] < x1
                          and cy - 260 <= w["y"] + w["h"] // 2 < top]
            date_words = sorted(date_words, key=lambda w: -w["y"])[:1]
            heading = bool(date_words)
        def measure(ax0, ax1, ignore=()):
            d, n1 = ink_amount(ink, ax0, y0, ax1, y1, ignore, parts=True)
            f, n2 = ink_amount(faint, ax0, y0, ax1, y1, ignore, parts=True)
            return d, f, max(n1, n2)
        if date_words:
            dw = min(date_words, key=lambda w: w["x"])
            dx = dw["x"] - 8
            ignore = [] if heading else [(w["x"], w["y"], w["x"] + w["w"], w["y"] + w["h"]) for w in date_words]
            sd, sf, sn = measure(x0, dx - 4)
            dd, df, dn = measure(dx + 4, x1, ignore)
            rows.append({"role": role, "label": text[:60], "signature": round(sd, 4), "signature_faint": round(sf, 4),
                         "date": round(dd, 4), "date_faint": round(df, 4), "has_date_box": True, "y": int(cy),
                         "sig_marks": sn, "date_marks": dn,
                         "sig_state": box_state(sd, sf, sn), "date_state": box_state(dd, df, dn)})
        else:
            sd, sf, sn = measure(x0, x1)
            rows.append({"role": role, "label": text[:60], "signature": round(sd, 4), "signature_faint": round(sf, 4),
                         "date": None, "date_faint": None, "has_date_box": False, "y": int(cy),
                         "sig_marks": sn, "date_marks": None,
                         "sig_state": box_state(sd, sf, sn), "date_state": None})
    # keep only rows that form a sign-off block (2+ signature rows on the page)
    release = rows if len(rows) >= 2 else []
    for r in release:
        r["table"] = "release"
    return release


def check_pdf(path: str) -> dict:
    res = {"path": path, "sha256": sha256(path), "pages": 0, "blocks": [], "gaps": [], "status": "no_block"}
    with tempfile.TemporaryDirectory() as td:
        try:
            pages = render(path, td)
        except Exception as e:  # unreadable / broken PDF
            res["error"] = f"render failed: {type(e).__name__}"
            return res
        res["pages"] = len(pages)
        for i, pg in enumerate(pages, start=1):
            try:
                rows = check_page(pg)
            except Exception as e:
                res.setdefault("page_errors", []).append(f"page {i}: {type(e).__name__}")
                continue
            if rows:
                res["blocks"].append({"page": i, "rows": rows})
    for b in res["blocks"]:
        for r in b["rows"]:
            where = "Final QC Release"
            if r["sig_state"] != "ok":
                res["gaps"].append({"page": b["page"], "where": where, "role": r["role"], "missing": "signature", "level": r["sig_state"]})
            if r["has_date_box"] and r["date_state"] != "ok":
                res["gaps"].append({"page": b["page"], "where": where, "role": r["role"], "missing": "date", "level": r["date_state"]})
    if res["blocks"]:
        res["status"] = "gaps" if res["gaps"] else "ok"
    return res


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print(__doc__)
        return 2
    out = argv[1]
    if argv[2] == "--list":
        with open(argv[3]) as f:
            pdfs = [l.strip() for l in f if l.strip()]
    else:
        pdfs = argv[2:]
    results = []
    for i, p in enumerate(pdfs, 1):
        r = check_pdf(p)
        results.append(r)
        print(f"[{i}/{len(pdfs)}] {r['status']:8s} gaps={len(r['gaps'])} {os.path.basename(p)}", flush=True)
    with open(out, "w") as f:
        json.dump({"method": METHOD, "files": results}, f, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
