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


