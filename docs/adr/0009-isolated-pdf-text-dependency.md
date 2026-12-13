# ADR 0009 — One isolated PDF text dependency

Status: accepted (2026-12-13). Supersedes ADR-0001's zero-runtime-dependency clause.

## Context

ADR-0001 chose no runtime packages so a clone runs with no native build and no supply-chain surface.
The House Clerk source needs positioned text from electronic PDFs; the parser keys on the printed
row geometry and must also type encrypted and scanned documents rather than crash. Node has no PDF
text extractor, and hand-rolling one is a larger correctness risk than one pinned package.

## Decision

1. Add exactly one runtime dependency, `pdfjs-dist` (pinned, lockfile committed).
2. Import it only from `src/document-text.js`. The parser sees `{ pages: [{ items: [{ x, y, text }] }] }`
   and typed errors, so the extractor can later be swapped for Poppler without touching the parser.
3. Keep every other runtime facility on Node built-ins: `node:http`, `node:sqlite`, `node:test`.
4. The front end stays plain ESM with no bundler.

## Consequences

- `pnpm install` is now required after a clone, and the lockfile is the supply-chain boundary for one
  package and its transitive set. `pnpm`'s supply-chain policy check runs on install.
- PDF handling is bounded to text extraction: no rendering, no OCR, no forms. A scan still rejects
  `needs_ocr`; an encrypted form still rejects typed rather than being decrypted with a user password.
- ADR-0001's other decisions (Node ESM, built-in SQLite, no bundler) are unchanged.
- A dependency-free build remains possible by swapping the document-text seam and dropping the
  package; the adapter contract does not change.
