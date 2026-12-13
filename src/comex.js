// The COMEX transport. CME blocks this machine's egress IP and answers 403 with a JSON apology on
// every path, including robots.txt; the same artifacts are served raw by the Wayback Machine. So a
// direct request is tried first and the archive is the fallback — never the other way round, because
// only the live copy is current on the day it is published. A 404 is a real absence and does not
// fall back: an archived copy of a page that no longer exists is not the thing we asked for.
//
// Freshness is bounded. A snapshot older than COMEX_SNAPSHOT_MAX_AGE_DAYS is refused, so a dead
// archive cannot keep presenting last month's metal as today's.
//
// Politeness: one request per second to CME, the same to the archive, a browser UA, and a timeout.

import {
  COMEX_AVAILABILITY_URL, COMEX_BASE, COMEX_PACE_MS, COMEX_SNAPSHOT_MAX_AGE_DAYS, COMEX_TIMEOUT_MS, COMEX_USER_AGENT
} from "./config.js";
import { DAY_MS } from "./dates.js";

export class ComexError extends Error {
  constructor(message, { status = null, route = null, retryable = false } = {}) {
    super(message);
    this.name = "ComexError";
    this.status = status;
    this.route = route;
    this.retryable = retryable;
  }
}

/** Sleep, one request per pace, per host. Injected clock for tests. */
export function makePacer({ paceMs = COMEX_PACE_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const last = new Map();
  return async function pace(host) {
    const previous = last.get(host);
    const now = Date.now();
    if (previous != null) {
      const wait = paceMs - (now - previous);
      if (wait > 0) await sleep(wait);
    }
    last.set(host, Date.now());
  };
}

/** The default transport: global fetch with a browser UA, a timeout, and no retries of its own. */
export function httpGet({ fetchImpl = globalThis.fetch, timeoutMs = COMEX_TIMEOUT_MS } = {}) {
  return async function get(target) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(target, {
        headers: { "User-Agent": COMEX_USER_AGENT, Accept: "*/*" },
        signal: controller.signal,
        redirect: "follow"
      });
      const buffer = Buffer.from(await response.arrayBuffer());
      return { status: response.status, bytes: buffer, contentType: response.headers.get("content-type") ?? null };
    } finally {
      clearTimeout(timer);
    }
  };
}

/** The archive's own availability answer: the newest snapshot, or null. */
export async function archivedSnapshot(url, { get, now = new Date(), maxAgeDays = COMEX_SNAPSHOT_MAX_AGE_DAYS } = {}) {
  const probe = `${COMEX_AVAILABILITY_URL}?url=${encodeURIComponent(url)}`;
  let answer;
  try {
    answer = await get(probe);
  } catch (error) {
    throw new ComexError(`The archive could not be asked about ${url} (${error.message}).`, { route: "archive", retryable: true });
  }
  if (answer.status !== 200) {
    throw new ComexError(`The archive answered ${answer.status} for ${url}.`, { status: answer.status, route: "archive", retryable: true });
  }
  let body;
  try {
    body = JSON.parse(answer.bytes.toString("utf8"));
  } catch {
    throw new ComexError(`The archive gave an unreadable answer for ${url}.`, { route: "archive", retryable: true });
  }
  const snapshot = body?.archived_snapshots?.closest;
  if (!snapshot?.available || !snapshot.url) return null;
  const stamp = snapshot.timestamp ? Date.parse(
    `${snapshot.timestamp.slice(0, 4)}-${snapshot.timestamp.slice(4, 6)}-${snapshot.timestamp.slice(6, 8)}`
  ) : NaN;
  if (!Number.isFinite(stamp)) return null;
  const ageDays = Math.floor((now.getTime() - stamp) / DAY_MS);
  if (ageDays > maxAgeDays) return null;
  return { url: snapshot.url, stampedAt: new Date(stamp).toISOString().slice(0, 10), ageDays };
}

/**
 * Fetch one COMEX artifact. Returns the bytes, the route that answered and, for an archived copy,
 * its date. Throws `ComexError` on a real absence or an exhausted pair of routes.
 */
export async function fetchArtifact(path, { get = httpGet(), pace = makePacer(), now = new Date(), maxAgeDays = COMEX_SNAPSHOT_MAX_AGE_DAYS } = {}) {
  const url = path.startsWith("http") ? path : `${COMEX_BASE}${path}`;
  let direct;
  try {
    await pace("cmegroup");
    direct = await get(url);
  } catch (error) {
    direct = { status: 0, error };
  }
  if (direct.status === 200 && direct.bytes?.length) {
    return { bytes: direct.bytes, url, route: "cme", snapshotDate: null, contentType: direct.contentType ?? null };
  }
  if (direct.status === 404) {
    throw new ComexError(`CME has no ${path} (404).`, { status: 404, route: "cme" });
  }
  if (direct.status === 200 && !direct.bytes?.length) {
    throw new ComexError(`CME returned an empty body for ${path}.`, { status: 200, route: "cme", retryable: true });
  }

  await pace("web.archive");
  const snapshot = await archivedSnapshot(url, { get, now, maxAgeDays });
  if (!snapshot) {
    const why = direct.status ? `CME answered ${direct.status}` : `CME was unreachable (${direct.error?.message ?? "unknown"})`;
    // 503, not the 403 that caused it: the caller treats 403 as a deletion and this is a retry.
    throw new ComexError(`${why} and no archive snapshot of ${path} is newer than ${maxAgeDays} days.`, {
      status: 503, route: "archive", retryable: true
    });
  }
  await pace("web.archive");
  let archived = await get(snapshot.url);
  // The archive rate-limits by burst; one polite retry is enough, and a second 429 is a real failure.
  if (archived.status === 429) {
    await pace("web.archive");
    archived = await get(snapshot.url);
  }
  if (archived.status !== 200 || !archived.bytes?.length) {
    throw new ComexError(`The archive snapshot of ${path} answered ${archived.status}.`, { status: 503, route: "archive", retryable: true });
  }
  return { bytes: archived.bytes, url, route: "archive", snapshotDate: snapshot.stampedAt, contentType: archived.contentType ?? null };
}

