import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { dirname } from "node:path";
import { KEY_PATH, RATE_LIMIT } from "./config.js";

let key = null;
const hits = new Map();

export function loadOrCreateKey(path = KEY_PATH) {
  if (existsSync(path)) {
    const existing = readFileSync(path, "utf8").trim();
    if (existing.length >= 24) {
      key = existing;
      return key;
    }
    console.warn(`API key file at ${path} was too short; regenerating.`);
  }
  mkdirSync(dirname(path), { recursive: true });
  key = randomBytes(24).toString("base64url");
  writeFileSync(path, `${key}\n`, "utf8");
  try { chmodSync(path, 0o600); } catch { /* best effort on Windows */ }
  return key;
}

export function initKey() {
  return loadOrCreateKey();
}

export function currentKey() {
  return key;
}

export function isLoopback(req) {
  const addr = req.socket.remoteAddress ?? "";
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

export function safeEqual(a = "", b = "") {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function presentedKey(req, url) {
  return req.headers["x-api-key"] || url.searchParams.get("key") || "";
}

export function rateLimit(req, now = Date.now()) {
  const bucket = presentedKey(req, new URL(req.url, "http://local")).slice(0, 16) || req.socket.remoteAddress;
  const cutoff = now - RATE_LIMIT.windowMs;
  const list = (hits.get(bucket) ?? []).filter((t) => t > cutoff);
  if (list.length >= RATE_LIMIT.max) {
    hits.set(bucket, list);
    return { ok: false, retryAfter: Math.ceil((list[0] + RATE_LIMIT.windowMs - now) / 1000) };
  }
  list.push(now);
  hits.set(bucket, list);
  return { ok: true };
}

export function resetRateLimit() {
  hits.clear();
}
