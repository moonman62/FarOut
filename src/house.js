// The House Clerk domain, narrow on purpose: the annual disclosure index's URL and row shape, the
// official member list's URL and row shape, the per-Document PDF URL, and a paced transport. The
// source adapter owns selection and the plan; this module owns bytes and parsing.
//
// The index is metadata only (who filed what kind of report, and when) — transaction rows live in
// the PDF. Index rows are `<Member>` blocks under `<FinancialDisclosure>`; a truncated or empty body
// throws so discovery can fail closed rather than treat a bad day as "nothing filed".

import {
  HOUSE_BACKOFF_MS,
  HOUSE_DISCLOSURE_URL,
  HOUSE_MAX_ATTEMPTS,
  HOUSE_MEMBER_DATA_URL,
  HOUSE_MIN_REQUEST_INTERVAL_MS
} from "./config.js";
import { requireContact, secUserAgent } from "./contact.js";

const REQUEST_TIMEOUT_MS = 20_000;
const STATE_DISTRICT = /^([A-Z]{2})(\d{2})$/;
const FIELD = (name) => new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i");
const ATTRIBUTE = (name) => new RegExp(`\\b${name}="([^"]*)"`, "i");

/** `comcode` → published name from the list's parallel `<committees>` block. */
function parseCommitteeNames(xml) {
  const block = String(xml ?? "").match(/<committees\b[^>]*>([\s\S]*?)<\/committees>/i)?.[1] ?? "";
  const names = new Map();
  for (const match of block.matchAll(/<committee\b([^>]*)>([\s\S]*?)<\/committee>/gi)) {
    const comcode = match[1].match(ATTRIBUTE("comcode"))?.[1]?.toUpperCase();
    if (!comcode) continue;
    names.set(comcode, field(match[2], "committee-name") || null);
  }
  return names;
}

/** One member's assignments and subcommittees, in list order. */
function parseAssignments(block, names) {
  const subcommittees = [...block.matchAll(/<subcommittee\b([^>]*?)\/?>/gi)].map((match) => ({
    subcomcode: match[1].match(ATTRIBUTE("subcomcode"))?.[1]?.toUpperCase() ?? null,
    rank: Number(match[1].match(ATTRIBUTE("rank"))?.[1]) || null,
    leadership: match[1].match(ATTRIBUTE("leadership"))?.[1] ?? null
  })).filter((entry) => entry.subcomcode);
  const byCode = new Map();
  for (const match of block.matchAll(/<committee\b([^>]*?)\/?>/gi)) {
    const comcode = match[1].match(ATTRIBUTE("comcode"))?.[1]?.toUpperCase();
    if (!comcode) continue;
    const rank = Number(match[1].match(ATTRIBUTE("rank"))?.[1]);
    const prior = byCode.get(comcode);
    if (prior) {
      // The Clerk repeats a committee node for each subcommittee group; keep one assignment.
      if (!prior.subcommittees.length && subcommittees.length) prior.subcommittees = subcommittees;
      if (prior.rank === null && Number.isFinite(rank)) prior.rank = rank;
      continue;
    }
    byCode.set(comcode, {
      comcode,
      rank: Number.isFinite(rank) ? rank : null,
      name: names.get(comcode) ?? null,
      subcommittees
    });
  }
  return [...byCode.values()].map((entry) => entry.subcommittees.length
    ? entry
    : { comcode: entry.comcode, rank: entry.rank, name: entry.name });
}

/** A failed House request that carries its HTTP status so discovery can report it honestly. */
export class HouseTransportError extends Error {
  constructor(status, message, { url } = {}) {
    super(message);
    this.name = "HouseTransportError";
    this.status = status;
    this.url = url ?? null;
  }
}

export function houseIndexUrl(year) {
  return `${HOUSE_DISCLOSURE_URL}financial-pdfs/${year}FD.zip`;
}

export function houseDocumentUrl(year, docId) {
  return `${HOUSE_DISCLOSURE_URL}ptr-pdfs/${year}/${docId}.pdf`;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Decode the handful of entities the Clerk's XML actually uses, numeric ones included. */
export function decodeEntities(value) {
  return String(value ?? "")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&(\w+);/g, (whole, name) => ENTITIES[name.toLowerCase()] ?? whole)
    .trim();
}

/** One field's decoded text, or an empty string when the tag is absent or self-closing. */
function field(block, name) {
  return decodeEntities(block.match(FIELD(name))?.[1] ?? "");
}

/** `M/D/YYYY` from the index to a plain ISO day, or null when it is absent or impossible. */
export function parseIndexDate(value) {
  const match = String(value ?? "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return null;
  const [, month, day, year] = match.map(Number);
  const stamp = new Date(Date.UTC(year, month - 1, day));
  if (stamp.getUTCMonth() !== month - 1 || stamp.getUTCDate() !== day) return null;
  return stamp.toISOString().slice(0, 10);
}

/**
 * Parse the annual index. A body with no rows, no closing root or a row without a numeric DocID is
 * an unusable index, and throws; the caller must not advance past it.
 *
 * @returns {{prefix:string, last:string, first:string, suffix:string, filingType:string,
 *            stateDst:string, year:string, filingDate:string|null, docId:string}[]}
 */
export function parseHouseIndex(xml) {
  const body = String(xml ?? "");
  if (!body.trim()) throw new Error("The House index is empty.");
  if (!/<\/FinancialDisclosure>\s*$/i.test(body)) throw new Error("The House index is truncated (no closing root).");

  const blocks = body.split(/<Member>/i).slice(1);
  return blocks.map((block, index) => {
    const docId = field(block, "DocID");
    if (!/^\d+$/.test(docId)) {
      throw new Error(`The House index is malformed: row ${index + 1} has no numeric DocID.`);
    }
    return {
      prefix: field(block, "Prefix"),
      last: field(block, "Last"),
      first: field(block, "First"),
      suffix: field(block, "Suffix"),
      filingType: field(block, "FilingType").toUpperCase(),
      stateDst: field(block, "StateDst").toUpperCase(),
      year: field(block, "Year"),
      filingDate: parseIndexDate(field(block, "FilingDate")),
      docId
    };
  });
}

/**
 * Parse the official member list into House rows: bioguide id, name parts, state, district, chamber
 * and the member's committee assignments. The list's parallel `<committees>` block supplies the
 * published committee name; an unknown code keeps its code as the only identity.
 */
export function parseMemberData(xml) {
  const body = String(xml ?? "");
  const names = parseCommitteeNames(body);
  const blocks = body.split(/<member>/i).slice(1);
  if (!blocks.length) throw new Error("The member list is malformed (no members).");
  const members = [];
  for (const block of blocks) {
    const bioguideId = field(block, "bioguideID");
    const statedistrict = field(block, "statedistrict").toUpperCase();
    const last = field(block, "lastname");
    const first = field(block, "firstname");
    const postal = block.match(/<state\b[^>]*\bpostal-code="([A-Z]{2})"/i)?.[1] ?? null;
    const match = statedistrict.match(STATE_DISTRICT);
    if (!bioguideId || !last || !match) continue;
    const [, districtState, district] = match;
    members.push({
      bioguideId,
      firstName: first,
      lastName: last,
      suffix: field(block, "suffix") || null,
      name: [first, last].filter(Boolean).join(" "),
      state: postal ?? districtState,
      district,
      stateDistrict: statedistrict,
      chamber: "House",
      party: field(block, "party") || null,
      committees: parseAssignments(block, names)
    });
  }
  if (!members.length) throw new Error("The member list is malformed (no usable members).");
  return members;
}

/** Stable name comparison: case, periods, quotes and commas are noise, the first name token is not. */
export function normalizeName(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[.,"'’]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function firstNameToken(value) {
  return normalizeName(value).split(" ")[0] ?? "";
}

/** The membership match key: last name, first name token, and state/district. */
export function memberKey({ lastName, firstName, stateDistrict }) {
  return `${normalizeName(lastName)}|${firstNameToken(firstName)}|${stateDistrict}`;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A paced House transport. It declares the same contact User-Agent as EDGAR, waits at least the
 * politeness interval between requests and backs off on 403/429/5xx.
 */
export function createHouseTransport({
  fetchImpl = globalThis.fetch,
  userAgent = null,
  minIntervalMs = HOUSE_MIN_REQUEST_INTERVAL_MS,
  maxAttempts = HOUSE_MAX_ATTEMPTS,
  backoffMs = HOUSE_BACKOFF_MS,
  now = () => Date.now(),
  sleep = defaultSleep
} = {}) {
  if (typeof fetchImpl !== "function") throw new Error("The House transport needs a fetch implementation.");
  const agent = userAgent ?? secUserAgent(requireContact());
  if (!agent) throw new Error("The House transport needs a declared User-Agent.");

  let nextRequestAt = 0;
  const requests = [];

  async function pace() {
    const at = now();
    if (at < nextRequestAt) await sleep(nextRequestAt - at);
    nextRequestAt = Math.max(now(), at) + minIntervalMs;
  }

  async function request(url, accept) {
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await pace();
      requests.push(url);
      let response = null;
      try {
        response = await fetchImpl(url, {
          headers: { "User-Agent": agent, Accept: accept },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
      } catch (err) {
        lastError = new HouseTransportError(0, `Network error for ${url}: ${err.message}`, { url });
      }
      if (response) {
        if (response.ok) return response;
        lastError = new HouseTransportError(response.status, `HTTP ${response.status} for ${url}`, { url });
        if (!(response.status === 403 || response.status === 429 || response.status >= 500)) throw lastError;
      }
      if (attempt < maxAttempts) await sleep(backoffMs * 2 ** (attempt - 1));
    }
    throw lastError;
  }

  return {
    requests,
    /** The year's index ZIP bytes: one request, XML and TXT entries, no PDFs. */
    async indexZip(year) {
      const url = houseIndexUrl(year);
      const response = await request(url, "application/zip, application/x-zip-compressed");
      return Buffer.from(await response.arrayBuffer());
    },
    /** The official member list XML. */
    async memberData() {
      const response = await request(HOUSE_MEMBER_DATA_URL, "application/xml, text/xml");
      return await response.text();
    },
    /** One PTR document; the parser is a later ticket, the bytes are not. */
    async fetchDocument(year, docId) {
      const url = houseDocumentUrl(year, docId);
      const response = await request(url, "application/pdf");
      return { bytes: Buffer.from(await response.arrayBuffer()), name: `${docId}.pdf`, url };
    }
  };
}
