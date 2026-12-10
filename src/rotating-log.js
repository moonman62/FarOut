// A tiny size-rotating log for the unattended path. The nightly task appends here, so a bad
// week leaves bounded evidence instead of one file that grows until the disk notices.
//
// Rotation is size-based and lazy: an archive chain `<file>.1` (newest) .. `<file>.keep` is
// shifted on the write that would cross the budget. Synchronous by design — one writer, low volume.

import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";

/**
 * @param {string} file
 * @param {{maxBytes?: number, keep?: number, now?: () => Date}} options
 * @returns {{path: string, write: (line: string) => void, close: () => void}}
 */
export function createRotatingLog(file, { maxBytes = 5_000_000, keep = 5, now = () => new Date() } = {}) {
  if (!file) throw new Error("A rotating log needs a file path.");
  if (!(maxBytes > 0)) throw new Error("maxBytes must be positive.");
  if (!(keep >= 1)) throw new Error("keep must be at least 1.");

  mkdirSync(dirname(file), { recursive: true });
  let size = existsSync(file) ? statSync(file).size : 0;

  const rotate = () => {
    const oldest = `${file}.${keep}`;
    if (existsSync(oldest)) unlinkSync(oldest);
    for (let i = keep - 1; i >= 1; i--) {
      const from = `${file}.${i}`;
      if (existsSync(from)) renameSync(from, `${file}.${i + 1}`);
    }
    if (existsSync(file)) renameSync(file, `${file}.1`);
    size = 0;
  };

  return {
    path: file,
    write(line) {
      const text = `${now().toISOString()} ${String(line ?? "").replace(/\r?\n$/, "")}\n`;
      // An empty file is written even when one line exceeds the budget, so it cannot rotate forever.
      if (size > 0 && size + text.length > maxBytes) rotate();
      appendFileSync(file, text);
      size += text.length;
    },
    close() { /* synchronous writes; kept for symmetry */ }
  };
}
