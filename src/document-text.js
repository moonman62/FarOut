// The document-text seam. One function turns document bytes into positioned text items; everything
// PDF-specific (the `pdfjs-dist` legacy build, its worker, its exception names) stays behind it so a
// later Poppler swap is one module, not a parser rewrite.
//
// The seam fails typed. A password-protected file is `encrypted_pdf` and a broken file is
// `malformed_pdf`; an empty document is `empty_document`. A file with no text layer (a scan) still
// extracts successfully with zero items — whether that is `needs_ocr` is the parser's call.

import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

export class DocumentTextError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "DocumentTextError";
    this.code = code;
  }
}

const MAGIC = Buffer.from("%PDF-");

/** One item per text run, with the page-space position the row geometry is built from. */
/**
 * Extract every page's text items in reading order (top to bottom, left to right).
 *
 * @param {Buffer|Uint8Array} bytes
 * @param {{password?: string}} [options] the empty password decrypts the Clerk's electronic PDFs
 * @returns {Promise<{pages: {items: {x: number, y: number, text: string}[]}[]}>}
 */
export async function extractPdfText(bytes, { password = "" } = {}) {
  // pdfjs rejects a Buffer (a Uint8Array subclass); take a plain copy.
  const data = bytes instanceof Uint8Array ? new Uint8Array(bytes) : new Uint8Array(bytes ?? []);
  if (!data.length) throw new DocumentTextError("empty_document", "The document had no bytes.");
  if (!Buffer.from(data.subarray(0, MAGIC.length)).equals(MAGIC)) {
    throw new DocumentTextError("malformed_pdf", "The document is not a PDF (no %PDF- header).");
  }

  const task = getDocument({
    data,
    password,
    // Node has no font faces; text extraction only needs the embedded ToUnicode maps.
    useSystemFonts: false,
    disableFontFace: true,
    isEvalSupported: false,
    verbosity: 0
  });

  try {
    const doc = await task.promise;
    const pages = [];
    for (let number = 1; number <= doc.numPages; number++) {
      const page = await doc.getPage(number);
      const content = await page.getTextContent();
      const items = [];
      for (const item of content.items) {
        const text = String(item.str ?? "").replace(/\u0000/g, " ").replace(/\s+/g, " ").trim();
        if (!text) continue;
        items.push({
          x: Number(item.transform?.[4]) || 0,
          y: Number(item.transform?.[5]) || 0,
          text
        });
      }
      items.sort((a, b) => b.y - a.y || a.x - b.x);
      pages.push({ items });
    }
    return { pages };
  } catch (err) {
    // pdfjs distinguishes a password demand from a broken structure by exception name.
    if (err?.name === "PasswordException") {
      throw new DocumentTextError("encrypted_pdf", "The PDF needs a password the empty-password open could not supply.");
    }
    if (err?.name === "InvalidPDFException" || err?.name === "FormatError" || err?.name === "ResponseException") {
      throw new DocumentTextError("malformed_pdf", `The PDF is malformed: ${err.message}`);
    }
    throw new DocumentTextError("malformed_pdf", `The PDF could not be read: ${err?.message ?? err}`);
  } finally {
    await task.destroy().catch(() => {});
  }
}

