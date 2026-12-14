// Syntax-check served/test modules and reject encoding noise. Run by `pnpm check` and the hook.
import { readdirSync, statSync, readFileSync } from "node:fs";
import { join, extname } from "node:path";
import { spawnSync } from "node:child_process";

const ROOTS = ["src", "public", "scripts", "test"];
const SKIP = new Set(["node_modules", "data", "shots", "prototype", ".git", ".scratch"]);
const MOJIBAKE = /â€|Â·|Â |â€™|â€œ/;
// SQL belongs in src/repo.js. The seeder authors fixture rows and the e2e inspector is a debug
// print, so both are allowed their own statements; anything else in scripts/ must go through repo.
const SQL_EXEMPT = new Set(["scripts/seed.js", "scripts/e2e-inspect.js"]);
// A named import that no longer exists is an import-time crash the suite never sees unless something
// imports the file. Resolve every relative named import against the target module's own exports.
const RELATIVE_IMPORT = /import\s*\{([^}]*)\}\s*from\s*"(\.{1,2}\/[^"]+)"/g;
const EXPORT_NAMED = /export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/g;
const EXPORT_BLOCK = /export\s*\{([^}]*)\}/g;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) walk(path, out);
    else if ([".js", ".mjs"].includes(extname(name))) out.push(path);
  }
  return out;
}

// A path argument scopes the run, so a test can prove one rule without walking the tree.
const targets = process.argv.slice(2);
const files = targets.length ? targets : ROOTS.flatMap((root) => {
  try { return walk(root); } catch { return []; }
});

function missingImports(file, source) {
  const dir = file.replace(/\\/g, "/").split("/").slice(0, -1).join("/");
  const missing = [];
  for (const match of source.matchAll(RELATIVE_IMPORT)) {
    const names = match[1].split(",").map((name) => name.trim().split(/\s+as\s+/)[0]).filter(Boolean);
    const target = join(dir || ".", match[2]);
    let text;
    try { text = readFileSync(target, "utf8"); } catch {
      // A usage line often names a path from the repo root; try that before calling it unresolved.
      try { text = readFileSync(match[2].replace(/^\.\//, ""), "utf8"); } catch { missing.push(`${match[2]} (unresolved)`); continue; }
    }
    const exported = new Set([...text.matchAll(EXPORT_NAMED)].map((hit) => hit[1]));
    for (const block of text.matchAll(EXPORT_BLOCK)) {
      for (const entry of block[1].split(",")) {
        const alias = entry.trim().split(/\s+as\s+/);
        const name = (alias[1] ?? alias[0]).trim();
        if (name) exported.add(name);
      }
    }
    if (/export\s+\*/.test(text)) continue;
    for (const name of names) if (!exported.has(name)) missing.push(`${name} from ${match[2]}`);
  }
  return missing;
}

let failed = 0;
for (const file of files) {
  const run = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (run.status !== 0) {
    failed++;
    console.error(`syntax: ${file}\n${run.stderr}`);
  }
  if (file.replace(/\\/g, "/") === "scripts/check-syntax.js") continue;
  const bytes = readFileSync(file);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    failed++;
    console.error(`encoding: ${file} starts with a BOM`);
  }
  if (MOJIBAKE.test(bytes.toString("utf8"))) {
    failed++;
    console.error(`encoding: ${file} carries double-encoded punctuation`);
  }
  const missing = missingImports(file, bytes.toString("utf8"));
  if (missing.length) {
    failed++;
    console.error(`import: ${file} names ${missing.join(", ")}`);
  }
  const normalized = file.replace(/\\/g, "/");
  if (normalized.startsWith("scripts/") && !SQL_EXEMPT.has(normalized) && /\bdb\.prepare\(/.test(bytes.toString("utf8"))) {
    failed++;
    console.error(`sql: ${file} runs db.prepare(); move the statement to src/repo.js`);
  }
}

// Markdown carries the same encoding risk but no syntax step.
function walkDocs(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) walkDocs(path, out);
    else if (extname(name) === ".md") out.push(path);
  }
  return out;
}
for (const file of ["README.md", "AGENTS.md", "CODING_STANDARDS.md", "GLOSSARY.md"].map((f) => f).filter((f) => { try { statSync(f); return true; } catch { return false; } }).concat(walkDocs("docs"))) {
  if (MOJIBAKE.test(readFileSync(file, "utf8"))) {
    failed++;
    console.error(`encoding: ${file} carries double-encoded punctuation`);
  }
}

if (failed) {
  console.error(`${failed} problem(s) found`);
  process.exit(1);
}
console.log(`syntax ok: ${files.length} files`);


