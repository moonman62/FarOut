// Opt-in OCR for scanned documents. A scan has no text layer, so pdfjs returns nothing and the parse
// rejects as `needs_ocr`; this turns the pages into positioned words and hands them to the same parser
// that reads an electronic PDF.
//
// Two external tools, both CLI, both optional at runtime: `pdftoppm` (poppler) rasterises a page,
// `tesseract` reads it as TSV with word boxes. Their absence is a named state, never a crash — the desk
// keeps working with the backlog and `pnpm ocr` is the repair.
//
// The word geometry is normalised to the pdfjs shape (`x` right, `y` up) so no parser learns that OCR
// happened. Confidence lives in the GROUPED line, not the row, so a downstream reader can discount.

import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const DPI = 400;
// psm 3 (auto page segmentation) reads a ruled table far better than the single-block modes; the grid
// is what defeats them. Measured on the scan fixture: psm 6 found no date, psm 3 found two.
const PSM = "3";

export class OcrError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "OcrError";
    this.code = code;
  }
}

/** A tool from PATH, or from a winget package tree, which does not always publish an alias. */
export function findTool(name, { path = process.env.PATH ?? "", packages = null } = {}) {
  for (const dir of path.split(";").filter(Boolean)) {
    try {
      const hit = readdirSync(dir).find((entry) => entry.toLowerCase() === `${name.toLowerCase()}.exe`);
      if (hit) return join(dir, hit);
    } catch { /* an unreadable PATH entry is not a failure */ }
  }
  // An installer that publishes no alias drops the binary under Program Files instead.
  const programRoots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], join(homedir(), "AppData", "Local", "Programs")].filter(Boolean);
  for (const root of programRoots) {
    for (const hit of findBinary(root, `${name}.exe`, 0)) return hit;
  }
  const root = packages ?? join(homedir(), "AppData", "Local", "Microsoft", "WinGet", "Packages");
  try {
    for (const entry of readdirSync(root)) {
      for (const hit of findBinary(join(root, entry), `${name}.exe`)) return hit;
    }
  } catch { /* no winget tree */ }
  return null;
}

function findBinary(dir, leaf, depth = 0) {
  if (depth > 6) return [];
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.toLowerCase() === leaf.toLowerCase()) return [join(dir, entry.name)];
      if (!entry.isDirectory()) continue;
      const found = findBinary(join(dir, entry.name), leaf, depth + 1);
      if (found.length) return found;
    }
  } catch { /* unreadable subtree */ }
  return [];
}

/** Both tools, or a named reason. */
export function ocrTools({ path, packages } = {}) {
  const tesseract = findTool("tesseract", { path, packages });
  const pdftoppm = findTool("pdftoppm", { path, packages });
  if (!tesseract || !pdftoppm) {
    return { ok: false, code: "ocr_unavailable", tesseract, pdftoppm, message: `OCR needs tesseract and pdftoppm; missing ${[!tesseract && "tesseract", !pdftoppm && "pdftoppm"].filter(Boolean).join(" and ")}.` };
  }
  return { ok: true, tesseract, pdftoppm };
}

/**
 * TSV rows into pdfjs-shaped items, one per recognised word. The parser matches exact words
 * (`Transaction`, `Owner`), so a joined line would never look like text pdfjs produced.
 */
export function itemsFromTsv(tsv) {
  const pages = new Map();
  for (const row of String(tsv ?? "").split(/\r?\n/)) {
    const cells = row.split("\t");
    if (cells.length < 12 || cells[0] !== "5") continue;
    const [, page, , , , , left, top, , height, confidence, text] = cells;
    if (!text || !text.trim()) continue;
    const list = pages.get(Number(page)) ?? [];
    list.push({
      x: Number(left),
      // pdfjs counts y upward from the page bottom; tesseract counts down. Normalise by negating.
      y: -(Number(top) + Number(height)),
      text: text.trim(),
      confidence: Number(confidence) || 0
    });
    pages.set(Number(page), list);
  }
  return [...pages.entries()].sort((a, b) => a[0] - b[0]).map(([, items]) => ({ items, ocr: true }));
}

/** Rasterise and read one PDF. Returns pdfjs-shaped pages, plus the mean confidence. */
export async function ocrPdf(bytes, { tools = ocrTools(), dpi = DPI, timeoutMs = 120_000 } = {}) {
  if (!tools.ok) throw new OcrError(tools.code, tools.message);
  if (!bytes?.length) throw new OcrError("empty_document", "The document had no bytes.");
  const dir = mkdtempSync(join(tmpdir(), "farout-ocr-"));
  try {
    const source = join(dir, "scan.pdf");
    writeFileSync(source, bytes);
    let raster;
    try {
      raster = await run(tools.pdftoppm, ["-r", String(dpi), "-png", source, join(dir, "page")], { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 });
    } catch (err) {
      throw new OcrError("raster_failed", `pdftoppm failed: ${err.message}`);
    }
    void raster;
    const pages = readdirSync(dir).filter((name) => /^page-\d+\.png$/i.test(name)).sort();
    if (!pages.length) throw new OcrError("raster_failed", "pdftoppm produced no page image.");
    const items = [];
    const pageConfidence = [];
    for (const page of pages) {
      let stdout;
      try {
        ({ stdout } = await run(tools.tesseract, [join(dir, page), "stdout", "-l", "eng", "--psm", PSM, "tsv"], { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }));
      } catch (err) {
        throw new OcrError("ocr_failed", `tesseract failed on page ${page}: ${err.message}`);
      }
      // Confidence is per page, so a reader can tell one bad page from a bad document.
      const parsed = itemsFromTsv(stdout).map((entry) => ({ ...entry, ocr: true }));
      for (const entry of parsed) items.push(entry);
      const scores = parsed.flatMap((entry) => entry.items.map((item) => item.confidence));
      pageConfidence.push(scores.length ? Math.round(scores.reduce((sum, value) => sum + value, 0) / scores.length) : 0);
    }
    const confidence = pageConfidence.length
      ? Math.round(pageConfidence.reduce((sum, value) => sum + value, 0) / pageConfidence.length)
      : 0;
    return { pages: items, confidence, page_confidence: pageConfidence };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

