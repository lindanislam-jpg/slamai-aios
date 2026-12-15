/**
 * Which issued quality packs are really still out?
 *
 * The "1. Issued" folders in SharePoint are not a clean register: they hold the
 * packs sent to the floor, but also weld maps, blank QF templates and
 * screenshots that never come back, and completed packs usually come back
 * under a different name ("Number 1.pdf" issued → "Skid No 1 (C1-CE1-A).pdf"
 * returned). Counting every issued file as "not back" overstates the chase
 * list badly, so each issued item is classified by name:
 *
 *   back       – a returned file in the same project has the same unit
 *                (e.g. "1", "b1", "ch3", "skid d", "frame 19") and, if the issued
 *                name names an activity (painting, drilling, bolt torquing),
 *                the returned path names it too.
 *   reference  – weld maps, blank QF templates, screenshots, images, archive
 *                folders: not expected back.
 *   out        – everything else: the real chase list.
 *
 * This is a name match only. It never changes a pack; the page labels it
 * "matched by name — check" and people confirm with "Mark returned".
 */

export type ChaseStatus = "back" | "reference" | "out";

const FILLER = new Set([
  "number", "no", "nr", "skid", "skids", "microsoft", "qc", "pack", "packs", "inspection", "inspections", "structural",
  "structure", "the", "and", "of", "steel", "quality", "site", "checks", "check", "type", "copy", "final", "rev",
]);
const ACTIVITIES: [string, RegExp][] = [
  ["paint", /\bpaint(ing)?\b/],
  ["drill", /\bdri?ll(ing)?\b/],
  ["bolt", /\bbolt(s|ing)?\b|\btorqu/],
  ["weld", /\bweld(ing)?\b(?!\s*map)/],
];

function clean(s: string): string {
  return s
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b\d{2}[.\-/]\d{2}[.\-/]\d{2,4}\b/g, " ") // dates like 20.07.2025
    .replace(/\b(amm|acs|qamm)\s*\d+[a-z]?\b/g, " ") // the project code itself says nothing about the unit
    .replace(/\b(no|nr|number)(\d)/g, "$1 $2") // "No1" → "No 1"
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Activity words named in a name or path ("paint", "drill", …). */
export function activities(s: string): Set<string> {
  const c = clean(s);
  return new Set(ACTIVITIES.filter(([, re]) => re.test(c)).map(([a]) => a));
}

/** The unit a name is about, e.g. "Number 10.Paint QC Pack.pdf" → "10", "Drilling Skid B No 1.xlsx" → "b 1". */
export function unitKey(name: string): string {
  const words = clean(name)
    .split(" ")
    .filter((w) => w && !FILLER.has(w) && !ACTIVITIES.some(([, re]) => re.test(w)) && !/^dri?ll/.test(w) && !/^paint/.test(w));
  return words.join(" ").replace(/\b0+(\d)/g, "$1");
}

export function isReference(name: string): boolean {
  const n = name.toLowerCase().trim();
  return (
    /weld\s*map/.test(n) ||
    /screenshot/.test(n) ||
    /\.(png|jpe?g|gif|bmp|heic)$/.test(n) ||
    /^archive$/.test(n) ||
    /^qf\s*\d/.test(n) || // blank QF form templates
    /\bto\s+\d+\b.*\bmap\b/.test(n)
  );
}

function near(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 6 || b.length < 6 || Math.abs(a.length - b.length) > 1) return false;
  // one edit apart (catches "Urlinford" / "Urlingford")
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

export interface ReturnedEntry { path: string; label: string }

/**
 * Every unit key a returned file can stand for: its own name, and its name
 * combined with each parent folder ("Skids B/Skid No 1.pdf" → "1", "b 1"),
 * plus each folder on its own ("Graiguenamanagh/Steel.pdf" → "graiguenamanagh").
 */
export function returnedKeys(path: string): string[] {
  const parts = path.split("/").filter(Boolean);
  const file = unitKey(parts[parts.length - 1] ?? "");
  const keys = new Set<string>();
  if (file) keys.add(file);
  for (const folder of parts.slice(0, -1)) {
    const f = unitKey(folder);
    if (!f) continue;
    keys.add(f);
    if (file) keys.add(`${f} ${file}`);
  }
  return [...keys];
}

export interface ChaseResult { status: ChaseStatus; matchedWith?: string }

export function buildReturnedIndex(entries: ReturnedEntry[]) {
  return entries.map((e) => ({ ...e, keys: returnedKeys(e.path), acts: activities(e.path) }));
}

export function classifyIssued(name: string, index: ReturnType<typeof buildReturnedIndex>): ChaseResult {
  if (isReference(name)) return { status: "reference" };
  const key = unitKey(name);
  if (!key) return { status: "out" };
  const acts = activities(name);
  const actsOk = (r: { acts: Set<string> }) => [...acts].every((a) => r.acts.has(a));
  let hit = index.find((r) => r.keys.some((k) => near(k, key)) && actsOk(r));
  // A generic name with no number ("Goalpost", "Admin") is a form used for
  // several units; it counts as back once any of them is back.
  if (!hit && !/\d/.test(key)) hit = index.find((r) => r.keys.some((k) => k.startsWith(`${key} `)) && actsOk(r));
  return hit ? { status: "back", matchedWith: hit.label } : { status: "out" };
}
