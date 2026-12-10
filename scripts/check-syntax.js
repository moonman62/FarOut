// Syntax-check every served and test module. Run by `pnpm check` and the pre-commit hook.
import { readdirSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import { spawnSync } from "node:child_process";

const ROOTS = ["src", "public", "scripts", "test"];
const SKIP = new Set(["node_modules", "data", "shots", "prototype", ".git", ".scratch"]);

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

const files = ROOTS.flatMap((root) => {
  try { return walk(root); } catch { return []; }
});

let failed = 0;
for (const file of files) {
  const run = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (run.status !== 0) {
    failed++;
    console.error(`syntax: ${file}\n${run.stderr}`);
  }
}
if (failed) {
  console.error(`${failed} file(s) failed syntax check`);
  process.exit(1);
}
console.log(`syntax ok: ${files.length} files`);
