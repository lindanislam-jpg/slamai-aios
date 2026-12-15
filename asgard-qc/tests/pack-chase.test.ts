import { describe, expect, it } from "vitest";
import { buildReturnedIndex, classifyIssued, isReference, unitKey } from "@/lib/pack-chase";

const idx = (paths: string[]) => buildReturnedIndex(paths.map((p) => ({ path: p, label: p })));

describe("which issued packs are really still out", () => {
  it("reads the unit a name is about", () => {
    expect(unitKey("Number 10.Paint QC Pack.pdf")).toBe("10");
    expect(unitKey("Skid No 1 (C1-CE1-A).pdf")).toBe("1");
    expect(unitKey("Drilling Skid B No 1.xlsx")).toBe("b 1");
    expect(unitKey("Roof Structure 001.xlsx")).toBe("roof 1");
    expect(unitKey("Roof 001.pdf")).toBe("roof 1");
  });

  it("treats weld maps, blank QF templates and images as reference, not outstanding", () => {
    for (const n of ["B1 Weld Map.pdf", "Number 1 to 20 Weld Map.pdf", "QF 6.42 Steel QC.xlsx", "Frame 19.png", "Screenshot 2025-06-03 072521.png", "Archive"]) expect(isReference(n)).toBe(true);
    expect(isReference("Number 1.pdf")).toBe(false);
  });

  it("finds packs that came back under another name (AMM602, AMM820, AMM487, AMM717, AMM578 patterns)", () => {
    const amm602 = idx(["ATS Skids/Structural QC Packs/Skid No 1.pdf", "ATS Skids/Painting QC Packs/Skid No 1.pdf", "ATS Skids/Structural QC Packs/Skid No 10.pdf"]);
    expect(classifyIssued("Number 1.pdf", amm602)).toMatchObject({ status: "back", matchedWith: "ATS Skids/Structural QC Packs/Skid No 1.pdf" });
    expect(classifyIssued("Number 1 Paint QC Pack.pdf", amm602)).toMatchObject({ status: "back", matchedWith: "ATS Skids/Painting QC Packs/Skid No 1.pdf" });
    expect(classifyIssued("Number 10.Paint QC Pack.pdf", amm602).status).toBe("out"); // only the structural pack for 10 is back
    expect(classifyIssued("Number 2.pdf", amm602).status).toBe("out");

    const amm820 = idx(["Skids A/CH1.pdf", "Skids B/Skid No 1.pdf"]);
    expect(classifyIssued("CH1.xlsx", amm820).status).toBe("back");
    expect(classifyIssued("CH1 Drlling.xlsx", amm820).status).toBe("out"); // the drilling check has not come back
    expect(classifyIssued("Skid B No 1.xlsx", amm820).status).toBe("back");

    expect(classifyIssued("B10.pdf", idx(["B1.pdf", "B10.pdf"])).status).toBe("back");
    expect(classifyIssued("B11.pdf", idx(["B1.pdf", "B10.pdf"])).status).toBe("out");
    expect(classifyIssued("Skid D.xlsx", idx(["Structural QC Packs/Skid D.pdf"])).status).toBe("back");
    expect(classifyIssued("Urlinford", idx(["Urlingford/Site QC Pack.pdf"])).status).toBe("back");
    expect(classifyIssued("Roof Structure 001.xlsx", idx(["Roof 001.pdf"])).status).toBe("back");
    expect(classifyIssued("Skid No1 (C1-CE1-A)-(C1-CE-B).xlsx", idx(["ATS Skids/Bolt Torquing Inspection/Skid No 1 (C1-CE1-A).pdf"])).status).toBe("back");
    expect(classifyIssued("AMM949 Admin QC Inspection.xlsx", idx(["Admin 1.pdf", "Colo 1.pdf"])).status).toBe("back");
    expect(classifyIssued("Goalpost.xlsx", idx(["Goalpost Wall GP 01.pdf"])).status).toBe("back");
    expect(classifyIssued("Insulation No 1.xlsx", idx(["Goalpost Wall GP 01.pdf"])).status).toBe("out");
  });
});
