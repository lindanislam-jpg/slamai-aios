import "server-only";
import {
  AlignmentType, BorderStyle, Document, TableLayoutType, Footer, Header, ImageRun, Packer, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, VerticalAlign, WidthType,
} from "docx";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";

/**
 * Corrective Action Report (QF 5.02) for one NCR, laid out like the company's
 * Word form: header block, Section 1 (assigner: causes + description),
 * Section 2 (assignee: containment 48 h, root cause 7 days, corrective 21 days,
 * preventative 30 days, impact, verification), photographic evidence and
 * Section 3 sign-off. Filled only from what is recorded on the NCR; anything
 * not yet recorded is left blank for the assignee to complete.
 */

const NAVY = "1F3864";
const GREY = "F2F2F2";
const FONT = "Arial";
const W = 10466; // usable width in twips (A4, 0.5" margins)

const fmt = (d: Date | null | undefined) => (d ? `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}.${d.getUTCFullYear()}` : "");
const border = { style: BorderStyle.SINGLE, size: 4, color: "999999" };
const borders = { top: border, bottom: border, left: border, right: border };

function run(text: string, o: { bold?: boolean; size?: number; color?: string; italics?: boolean } = {}) {
  return new TextRun({ text, font: FONT, bold: o.bold, italics: o.italics, size: o.size ?? 18, color: o.color });
}
function para(text: string, o: { bold?: boolean; italics?: boolean; size?: number; color?: string; align?: (typeof AlignmentType)[keyof typeof AlignmentType]; after?: number } = {}) {
  return new Paragraph({ alignment: o.align, spacing: { after: o.after ?? 40 }, children: [run(text, o)] });
}
/** Multi-line text as separate paragraphs (Word ignores "\n" inside a run). */
function lines(text: string | null | undefined, size = 18) {
  const parts = (text ?? "").split(/\r?\n/);
  return parts.map((l) => new Paragraph({ spacing: { after: 40 }, children: [run(l, { size })] }));
}
function cell(children: (Paragraph | Table)[], o: { fill?: string; width?: number; span?: number } = {}) {
  return new TableCell({
    children,
    columnSpan: o.span,
    width: o.width ? { size: o.width, type: WidthType.DXA } : undefined,
    shading: o.fill ? { type: ShadingType.CLEAR, color: "auto", fill: o.fill } : undefined,
    margins: { top: 60, bottom: 60, left: 100, right: 100 },
    verticalAlign: VerticalAlign.CENTER,
    borders,
  });
}
const label = (t: string, width?: number) => cell([para(t, { bold: true })], { fill: GREY, width });
const value = (t: string, width?: number) => cell([para(t)], { width });
const table = (rows: TableRow[]) => new Table({ width: { size: W, type: WidthType.DXA }, rows });
const spacer = () => new Paragraph({ spacing: { after: 120 }, children: [] });

function sectionHeader(title: string) {
  return new TableRow({ children: [cell([para(title, { bold: true, color: "FFFFFF", size: 20 })], { fill: NAVY })] });
}
function block(title: string, hint: string | null, body: string | null | undefined, by: string | null, date: Date | null) {
  return table([
    new TableRow({ children: [cell([new Paragraph({ spacing: { after: 40 }, children: [run(title, { bold: true }), ...(hint ? [run(`  (${hint})`, { italics: true, color: "888888", size: 16 })] : [])] })], { fill: GREY })] }),
    new TableRow({ children: [cell(body?.trim() ? lines(body) : [para(" "), para(" ")])] }),
    new TableRow({ children: [cell([new Paragraph({ children: [run(`Completed By: ${by ?? "____________________"}`, { bold: true }), run(`          Date: ${date ? fmt(date) : "__________"}`, { bold: true })] })], { fill: GREY })] }),
  ]);
}

/** The cause boxes on the form, ticked from what the NCR records. */
function causes(n: { defectCategory: string; department: string | null; stageOfDetection: string | null; description: string }) {
  const cat = n.defectCategory.toLowerCase();
  const dep = (n.department ?? "").toLowerCase();
  const text = `${n.stageOfDetection ?? ""} ${n.description}`.toLowerCase();
  return {
    "Customer Complaint": /client|customer/.test(text) && /complain|reported|punch/.test(text),
    "Design Issue": cat.includes("drawing") || dep.includes("design"),
    "Audit Finding": /audit/.test(text),
    "Supplier Issue / Problem": cat === "supplier" || dep === "supplier",
    "Estimating Issue": /estimat/.test(text),
    "Manufacturing Issue": ["workmanship", "dimensional", "coating", "missing component"].some((k) => cat.includes(k)) || dep.includes("fabrication") || dep.includes("welding") || dep.includes("manufactur") || dep.includes("painting"),
    "Problem / Deficiency – Management": dep.includes("projects"),
    "Health and Safety Issue": /\b(safety|pinch|injur\w*)\b|h&s/.test(text),
    "Installation Issue": /install/.test(text),
    "Damaged Goods / Materials / Equipment": /\b(damag\w*|scratch\w*|dent(ed|s)?|bent|broken?)\b/.test(text),
    "Quality Control Issue": cat.includes("documentation") || dep === "quality",
    "Quality Assurance Issue": cat.includes("material / traceability"),
  } as Record<string, boolean>;
}

export async function carDocx(ncrId: string): Promise<{ buffer: Buffer; filename: string }> {
  const n = await db.ncr.findUniqueOrThrow({
    where: { id: ncrId },
    include: {
      project: { select: { code: true, name: true } },
      actions: { orderBy: { createdAt: "asc" } },
      photos: { where: { deletedAt: null }, orderBy: { uploadedAt: "asc" }, take: 4 },
    },
  });
  const paper = n.relatedCodes.find((c) => /^NCR-\d{1,3}$/i.test(c));
  const carNo = paper ?? n.code;
  const firstLine = n.description.split(/\r?\n/).find((l) => l.trim() && !/^(raised|noted|transcribed)/i.test(l.trim())) ?? n.description;
  const subject = (n.componentRef || firstLine).replace(/\s+/g, " ").slice(0, 90);
  const tick = causes(n);
  const order = [
    ["Customer Complaint", "Design Issue", "Audit Finding"],
    ["Supplier Issue / Problem", "Estimating Issue", "Manufacturing Issue"],
    ["Problem / Deficiency – Management", "Health and Safety Issue", "Installation Issue"],
    ["Damaged Goods / Materials / Equipment", "Quality Control Issue", "Quality Assurance Issue"],
  ];
  const byType = (t: string) => n.actions.filter((a) => a.type === t && a.status !== "CANCELLED");
  const actionText = (t: string) => byType(t).map((a) => `${a.description}${a.ownerName ? ` (${a.ownerName}${a.dueDate ? `, due ${fmt(a.dueDate)}` : ""})` : ""}`).join("\n");
  const doneBy = (t: string) => {
    const done = byType(t).filter((a) => a.completedAt);
    return done.length ? { by: done[0].ownerName ?? null, at: done[done.length - 1].completedAt } : { by: null, at: null };
  };
  const impacts = [
    ["Structural", n.impactStructural], ["Safety", n.impactSafety], ["Schedule", n.impactSchedule],
    ["Customer", n.impactCustomer], ["Cost", n.impactCost], ["QMS", n.impactQms],
  ].filter(([, v]) => v).map(([k, v]) => `${k} impact: ${String(v).toLowerCase()}`);
  const impactText = [...impacts, n.impactNotes ?? ""].filter(Boolean).join("\n");

  const photoCells: TableCell[] = [];
  for (const [i, p] of n.photos.entries()) {
    let img: Paragraph = para("(photo not available)");
    try {
      const data = await storage().get(p.thumbKey ?? p.storageKey);
      img = new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ type: "jpg", data, transformation: { width: 300, height: 225 } })] });
    } catch {
      /* keep the placeholder */
    }
    photoCells.push(cell([img, para(`Photo ${i + 1} – ${p.caption ?? p.code}`, { size: 16, align: AlignmentType.CENTER })], { width: W / 2 }));
  }

  const half = W / 6;
  const children = [
    para("CORRECTIVE ACTION REPORT", { bold: true, size: 36, color: NAVY, align: AlignmentType.CENTER, after: 60 }),
    para(`Non-Conformance Report – ${subject} – ${n.project.code} ${n.project.name}`, { size: 22, color: "555555", align: AlignmentType.CENTER, after: 160 }),
    table([
      new TableRow({ children: [label("Project No:", half), value(n.project.code, half), label("Reported by:", half), value(n.detectedBy ?? n.raisedByName ?? "", half), label("Date Reported:", half), value(fmt(n.raisedAt), half)] }),
      new TableRow({ children: [label("Project Name:"), value(n.project.name), label("Assigned To:"), value(n.ownerName ?? ""), label("Date Issued:"), value(fmt(n.createdAt))] }),
      new TableRow({ children: [label("Department:"), value(n.department ?? ""), label("Process:"), value(n.stageOfDetection ?? n.defectCategory), label("CAR No:"), value(carNo)] }),
    ]),
    spacer(),
    table([
      sectionHeader("Section 1: To be completed by Assigner"),
      new TableRow({ children: [cell([para("The following factors caused this action report to be issued (tick all that apply):", { bold: true })], { fill: GREY })] }),
      new TableRow({
        children: [cell([
          new Table({
            width: { size: W - 240, type: WidthType.DXA },
            columnWidths: [450, 2957, 450, 2957, 450, 2958],
            layout: TableLayoutType.FIXED,
            rows: order.map((row) => new TableRow({ children: row.flatMap((k) => [cell([para(tick[k] ? "X" : "", { bold: true, align: AlignmentType.CENTER })], { width: 450 }), value(k, 2957)]) })),
          }),
        ])],
      }),
      new TableRow({ children: [cell([para("Description of Non-Conformance:", { bold: true })], { fill: GREY })] }),
      new TableRow({ children: [cell([...lines(n.description), ...(n.requirementRef ? [para(`Requirement: ${n.requirementRef}`, { italics: true })] : [])])] }),
    ]),
    spacer(),
    table([sectionHeader("Section 2: To be completed by Assignee")]),
    block("Containment Action:", "Must be completed and returned within 48 Hours", [n.containment ?? "", actionText("CONTAINMENT")].filter(Boolean).join("\n"), doneBy("CONTAINMENT").by, doneBy("CONTAINMENT").at),
    spacer(),
    block("Root Cause of Non-Conformance:", "Must be completed and returned within 7 Days", [n.rootCauseCategory ? `Category: ${n.rootCauseCategory}` : "", n.rootCause ?? ""].filter(Boolean).join("\n"), null, null),
    spacer(),
    block("Corrective Action:", "Must be completed and returned within 21 Days", [n.disposition ? `Disposition: ${n.disposition}` : "", n.repairMethod ?? "", actionText("CORRECTIVE")].filter(Boolean).join("\n"), doneBy("CORRECTIVE").by, doneBy("CORRECTIVE").at),
    spacer(),
    block("Preventative Action:", "Must be completed and returned within 30 Days", actionText("PREVENTIVE"), doneBy("PREVENTIVE").by, doneBy("PREVENTIVE").at),
    spacer(),
    table([
      new TableRow({ children: [cell([para("Impact Assessment:", { bold: true })], { fill: GREY })] }),
      new TableRow({ children: [cell(impactText ? lines(impactText) : [para(" "), para(" ")])] }),
    ]),
    spacer(),
    block("Verification of Effectiveness:", null, [n.verificationNotes ?? "", n.effectivenessNotes ?? ""].filter(Boolean).join("\n"), n.closedByName ?? n.effectivenessByName ?? null, n.verifiedAt ?? n.effectivenessAt ?? null),
    spacer(),
    table([
      sectionHeader("Photographic Evidence"),
      new TableRow({ children: [cell(photoCells.length ? [new Table({ width: { size: W - 200, type: WidthType.DXA }, rows: Array.from({ length: Math.ceil(photoCells.length / 2) }, (_, r) => new TableRow({ children: photoCells.slice(r * 2, r * 2 + 2).concat(photoCells.length % 2 && r === Math.ceil(photoCells.length / 2) - 1 ? [cell([para(" ")], { width: W / 2 })] : []) })) })] : [para("No photographs attached to this NCR in the QC dashboard.", { italics: true, color: "888888" })])] }),
    ]),
    spacer(),
    table([
      new TableRow({ children: [cell([para("Section 3: Sign-Off & Closure", { bold: true, color: "FFFFFF", size: 20 })], { fill: NAVY, span: 4 })] }),
      new TableRow({ children: [label("Quality Manager:", W / 4), value(n.closedByName ?? "", W / 4), label("Date:", W / 4), value(fmt(n.closedAt), W / 4)] }),
      new TableRow({ children: [label("Signature:"), value(""), label("Status:"), value(n.status === "CLOSED" ? "Closed" : n.status === "CANCELLED" ? "Cancelled" : "Open")] }),
    ]),
  ];

  const doc = new Document({
    creator: "Asgard QC dashboard",
    title: `Corrective Action Report ${carNo}`,
    styles: { default: { document: { run: { font: FONT, size: 18 } } } },
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 720, right: 720, bottom: 720, left: 720 } } },
      headers: { default: new Header({ children: [para("QF5.02 Rev2 24.04.20", { size: 16, color: "666666", align: AlignmentType.RIGHT })] }) },
      footers: { default: new Footer({ children: [para(`RG-006 Rev.0  |  QF 5.02  |  ISO 9001:2015 & EN 1090 Compliant  |  ${n.code}`, { size: 14, color: "888888" })] }) },
      children,
    }],
  });
  const buffer = await Packer.toBuffer(doc);
  const safe = subject.replace(/[\\/:*?"<>|]+/g, "").slice(0, 60).trim();
  return { buffer, filename: `CAR ${carNo} – ${safe}.docx` };
}
