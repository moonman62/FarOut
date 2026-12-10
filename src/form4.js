// Pure Form 4 XML -> signal rows or a typed rejection. No I/O, no database, no network.
//
// Rules come from ADR-0005 and docs/research/live-form4-feasibility.md: only the non-derivative
// table, only codes P and S, one row per (accession, table, row_index), every reporting owner kept
// with the first as lead actor, 10b5-1 sales mapped to plan_exit, lateness flagged but never dropped.
// Parsing is deliberately permissive about schema drift: aff10b5One and transactionTimeliness are
// absent before the 2023 schema and are tolerated.

import { deriveStrength, inferCrowding } from "./scoring.js";

/** The XSD transaction-code picklist, verbatim. Codes outside it are unknown, not merely unsupported. */
export const TRANSACTION_CODES = new Set("ACDEFGHIJLMOP S UWXZ".replace(/ /g, "").split(""));

/** Open-market codes. Everything else waits. */
export const SUPPORTED_CODES = new Set(["P", "S"]);

/** Table name recorded on every signal row. */
export const TABLE = "non_derivative";

const REASONS = {
  missing_accession: "The context carries no accession.",
  absent_xml: "The filing has no raw XML document.",
  malformed_xml: "The raw XML could not be parsed.",
  not_form4: "The document is not a Form 4 or 4/A.",
  missing_issuer: "The filing names no issuer CIK.",
  missing_symbol: "The filing names no trading symbol and the context supplies none.",
  missing_owners: "The filing names no reporting owner.",
  too_many_owners: "The filing names more than ten reporting owners.",
  missing_non_derivative_table: "The filing has no non-derivative table.",
  misordered_document: "The document elements are out of the v5.4 sequence.",
  malformed_row: "A non-derivative transaction row is incomplete.",
  unknown_code: "A non-derivative row carries an unknown transaction code.",
  no_supported_rows: "No non-derivative P or S transaction rows."
};

function slug(value) {
  return String(value ?? "unknown").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "unknown";
}

/** One actor id per reporting owner; CIK wins so identity follows the person across issuers. */
export function ownerActorId(owner) {
  return `owner:${owner.cik || slug(owner.name)}`;
}

function reject(code, message, detail = {}) {
  const base = message ?? REASONS[code] ?? code;
  return { ok: false, rejection: { code, message: `${base} ${detail.suffix ?? ""}`.trim(), ...detail } };
}

/* ------------------------------------------------------------------ XML */

class XmlError extends Error {}

/** Strip the SGML wrapper when a full submission .txt was fetched instead of the raw XML. */
export function extractXmlDocument(text) {
  const start = text.indexOf("<XML>");
  const end = text.lastIndexOf("</XML>");
  if (start >= 0 && end > start) return text.slice(start + 5, end);
  return text;
}

const NAMED_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(value) {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body] ?? whole;
  });
}

const NAME_START = /[A-Za-z_:]/;
const NAME_PART = /[A-Za-z0-9_:.\-]/;

/**
 * Parse XML into an element tree: { name, attrs, children } where children are elements or strings.
 * Small and strict enough to reject the malformed shapes we care about (unclosed, mismatched,
 * trailing junk, attribute-less sloppiness), with no dependency.
 */
export function parseXml(text) {
  const document = { name: "#document", attrs: {}, children: [] };
  const stack = [document];
  let i = 0;

  const fail = (what) => {
    throw new XmlError(`${what} at offset ${i}`);
  };
  const top = () => stack[stack.length - 1];

  while (i < text.length) {
    const ch = text[i];
    if (ch !== "<") {
      const end = text.indexOf("<", i);
      const slice = text.slice(i, end < 0 ? text.length : end);
      const value = decodeEntities(slice);
      if (value) top().children.push(value);
      i = end < 0 ? text.length : end;
      continue;
    }

    if (text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      if (end < 0) fail("unclosed comment");
      i = end + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", i)) {
      const end = text.indexOf("]]>", i + 9);
      if (end < 0) fail("unclosed CDATA");
      top().children.push(text.slice(i + 9, end));
      i = end + 3;
      continue;
    }
    if (text.startsWith("<?", i)) {
      const end = text.indexOf("?>", i + 2);
      if (end < 0) fail("unclosed processing instruction");
      i = end + 2;
      continue;
    }
    if (text.startsWith("<!", i)) {
      const end = text.indexOf(">", i + 2);
      if (end < 0) fail("unclosed declaration");
      i = end + 1;
      continue;
    }

    // Find the tag end, honouring quoted attribute values that may contain ">".
    let end = i + 1;
    let quote = null;
    for (; end < text.length; end++) {
      const c = text[end];
      if (quote) { if (c === quote) quote = null; continue; }
      if (c === '"' || c === "'") { quote = c; continue; }
      if (c === ">") break;
    }
    if (end >= text.length) fail("unclosed tag");

    const raw = text.slice(i + 1, end).trim();
    if (!raw) fail("empty tag");
    i = end + 1;

    if (raw[0] === "/") {
      const name = raw.slice(1).trim();
      if (!name) fail("empty closing tag");
      if (stack.length === 1) fail(`stray closing tag </${name}>`);
      if (top().name !== name) fail(`mismatched closing tag </${name}>, expected </${top().name}>`);
      stack.pop();
      continue;
    }

    let cursor = 0;
    if (!NAME_START.test(raw[cursor] ?? "")) fail("invalid element name");
    while (cursor < raw.length && NAME_PART.test(raw[cursor])) cursor++;
    const name = raw.slice(0, cursor);
    const attrs = {};
    let selfClosing = false;

    while (cursor < raw.length) {
      while (/\s/.test(raw[cursor] ?? "")) cursor++;
      if (cursor >= raw.length) break;
      if (raw[cursor] === "/") { selfClosing = true; cursor++; break; }
      if (!NAME_START.test(raw[cursor])) fail(`invalid attribute in <${name}>`);
      let nameEnd = cursor;
      while (nameEnd < raw.length && NAME_PART.test(raw[nameEnd])) nameEnd++;
      const attrName = raw.slice(cursor, nameEnd);
      cursor = nameEnd;
      while (/\s/.test(raw[cursor] ?? "")) cursor++;
      if (raw[cursor] !== "=") fail(`attribute ${attrName} has no value`);
      cursor++;
      while (/\s/.test(raw[cursor] ?? "")) cursor++;
      const quoteChar = raw[cursor];
      if (quoteChar !== '"' && quoteChar !== "'") fail(`attribute ${attrName} is unquoted`);
      cursor++;
      const valueEnd = raw.indexOf(quoteChar, cursor);
      if (valueEnd < 0) fail(`attribute ${attrName} is unterminated`);
      attrs[attrName] = decodeEntities(raw.slice(cursor, valueEnd));
      cursor = valueEnd + 1;
    }

    const node = { name, attrs, children: [] };
    top().children.push(node);
    if (!selfClosing) stack.push(node);
  }

  if (stack.length > 1) throw new XmlError(`unclosed element <${top().name}>`);
  const roots = document.children.filter((child) => typeof child !== "string" || child.trim());
  if (roots.length !== 1 || typeof roots[0] === "string") throw new XmlError("expected exactly one root element");
  return roots[0];
}

const elements = (node) => (node?.children ?? []).filter((child) => typeof child === "object");
const child = (node, name) => elements(node).find((c) => c.name === name) ?? null;
const children = (node, name) => elements(node).filter((c) => c.name === name);

/**
 * The v5.4 element sequence this validator checks. It is a hand-rolled order check, not a general
 * XSD engine: it does not validate types, facets or namespace prefixes beyond what parsing enforces.
 * Unknown elements are ignored rather than rejected, so later schema additions stay parseable.
 */
const DOCUMENT_SEQUENCE = [
  "schemaVersion", "documentType", "periodOfReport", "dateOfOriginalSubmission",
  "notSubjectToSection16", "issuer", "reportingOwner", "aff10b5One", "nonDerivativeTable",
  "derivativeTable", "footnotes", "remarks", "ownerSignature"
];

function misordered(root) {
  const rank = new Map(DOCUMENT_SEQUENCE.map((name, index) => [name, index]));
  let previous = -1;
  for (const node of elements(root)) {
    const value = rank.get(node.name);
    if (value == null) continue;
    if (value < previous) return node.name;
    previous = value;
  }
  return null;
}

function textOf(node) {
  if (!node) return "";
  return node.children.filter((c) => typeof c === "string").join("").replace(/\s+/g, " ").trim();
}

function pathValue(node, ...steps) {
  let cursor = node;
  for (const step of steps) cursor = child(cursor, step);
  return textOf(cursor);
}

function truthy(value) {
  const v = String(value ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

/* --------------------------------------------------------------- filing */

function readOwners(root) {
  return children(root, "reportingOwner").map((node) => {
    const rel = child(node, "reportingOwnerRelationship") ?? { children: [] };
    const title = pathValue(rel, "officerTitle");
    const other = pathValue(rel, "otherText");
    let role = "owner";
    if (truthy(pathValue(rel, "isOfficer"))) role = title || "officer";
    else if (truthy(pathValue(rel, "isDirector"))) role = "director";
    else if (truthy(pathValue(rel, "isTenPercentOwner"))) role = "ten_percent_owner";
    else if (truthy(pathValue(rel, "isOther"))) role = other || "other";
    return {
      cik: (pathValue(node, "reportingOwnerId", "rptOwnerCik") || "").padStart(10, "0").slice(-10) || null,
      name: pathValue(node, "reportingOwnerId", "rptOwnerName") || "Unnamed owner",
      role,
      title
    };
  });
}

function readRows(root) {
  const table = child(root, "nonDerivativeTable");
  const rows = children(table, "nonDerivativeTransaction");
  return rows.map((row, rowIndex) => ({
    rowIndex,
    code: pathValue(row, "transactionCoding", "transactionCode").toUpperCase(),
    date: pathValue(row, "transactionDate", "value"),
    shares: numeric(pathValue(row, "transactionAmounts", "transactionShares", "value")),
    price: numeric(pathValue(row, "transactionAmounts", "transactionPricePerShare", "value")),
    acquiredDisposed: pathValue(row, "transactionAmounts", "transactionAcquiredDisposedCode", "value").toUpperCase(),
    sharesAfter: numeric(pathValue(row, "postTransactionAmounts", "sharesOwnedFollowingTransaction", "value")),
    directOrIndirect: pathValue(row, "ownershipNature", "directOrIndirectOwnership", "value"),
    nature: pathValue(row, "ownershipNature", "natureOfOwnership", "value"),
    timeliness: pathValue(row, "transactionTimeliness", "value").toUpperCase() || null,
    security: pathValue(row, "securityTitle", "value")
  }));
}

function numeric(raw) {
  if (raw === "" || raw == null) return null;
  const n = Number(String(raw).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** Weekdays from one date (exclusive) to another (inclusive); holidays are not modelled. */
function businessDaysBetween(fromDate, toInstant) {
  const from = Date.parse(`${fromDate}T00:00:00Z`);
  const to = Date.parse(`${String(toInstant).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return 0;
  let days = 0;
  for (let at = from + 86_400_000; at <= to; at += 86_400_000) {
    const weekday = new Date(at).getUTCDay();
    if (weekday !== 0 && weekday !== 6) days++;
  }
  return days;
}

function described(owner) {
  return owner.role === "owner" ? owner.name : `${owner.name} (${owner.role})`;
}

function filingUrl(context, issuerCik, accession) {
  if (context.sourceUrl) return context.sourceUrl;
  const cik = String(Number(issuerCik));
  return `https://www.sec.gov/Archives/edgar/data/${cik}/${String(accession).replace(/-/g, "")}/${context.rawDocumentName ?? "form4.xml"}`;
}

/**
 * Parse one filing.
 *
 * @param {string|null} xml Raw Form 4 XML (or null when the document is absent).
 * @param {{accession:string, acceptanceAt:string, issuerCik?:string, ticker?:string,
 *          rawPath?:string, sourceUrl?:string, rawDocumentName?:string}} context
 * @returns {{ok:true, filing:object, signals:object[], warnings:object[]}
 *          |{ok:false, rejection:{code:string, message:string}}}
 */
export function parseForm4(xml, context) {
  const accession = String(context?.accession ?? "").trim();
  if (!accession) return reject("missing_accession");

  if (xml == null || !String(xml).trim()) return reject("absent_xml");

  let root;
  try {
    root = parseXml(extractXmlDocument(String(xml)));
  } catch (err) {
    return reject("malformed_xml", null, { suffix: `${err.message}.` });
  }

  if (root.name !== "ownershipDocument") return reject("not_form4", null, { suffix: `Root is <${root.name}>.` });

  const outOfOrder = misordered(root);
  if (outOfOrder) return reject("misordered_document", null, { suffix: `<${outOfOrder}> is out of sequence.` });

  const documentType = textOf(child(root, "documentType"));
  if (documentType !== "4" && documentType !== "4/A") {
    return reject("not_form4", null, { suffix: `documentType is "${documentType || "empty"}".` });
  }

  const issuerCik = pathValue(root, "issuer", "issuerCik") || context.issuerCik || null;
  if (!issuerCik) return reject("missing_issuer");

  const symbol = (pathValue(root, "issuer", "issuerTradingSymbol") || "").toUpperCase();
  const ticker = (symbol === "N/A" ? "" : symbol) || (context.ticker || "").toUpperCase();
  if (!ticker) return reject("missing_symbol");

  const owners = readOwners(root);
  if (!owners.length) return reject("missing_owners");
  if (owners.length > 10) return reject("too_many_owners", null, { suffix: `${owners.length} reporting owners.` });

  if (!child(root, "nonDerivativeTable")) return reject("missing_non_derivative_table");

  const planFlag = truthy(textOf(child(root, "aff10b5One")));
  const rows = readRows(root);
  const warnings = [];

  // Structural row validation runs for every transaction row, before the code split, so a broken
  // row is a rejection rather than a silent warning. Price stays optional for P/S (the fallback).
  for (const row of rows) {
    const missing = [
      !row.security && "security title",
      !row.date && "transaction date",
      !row.code && "transaction code",
      row.shares == null && "share count",
      row.acquiredDisposed !== "A" && row.acquiredDisposed !== "D" && "acquired/disposed code",
      row.sharesAfter == null && "post-transaction holding",
      row.directOrIndirect !== "D" && row.directOrIndirect !== "I" && "ownership nature"
    ].filter(Boolean);
    if (missing.length) {
      return reject("malformed_row", null, { suffix: `Row ${row.rowIndex} has no ${missing.join(", ")}.` });
    }
  }

  const signals = [];
  for (const row of rows) {
    if (!TRANSACTION_CODES.has(row.code)) {
      warnings.push({ code: "unknown_code", row_index: row.rowIndex, message: `Unknown transaction code "${row.code || "empty"}" on non-derivative row ${row.rowIndex}.` });
      continue;
    }
    if (!SUPPORTED_CODES.has(row.code)) continue;

    if (!row.date) return reject("malformed_row", null, { suffix: `Row ${row.rowIndex} has no transaction date.` });
    if (row.shares == null) return reject("malformed_row", null, { suffix: `Row ${row.rowIndex} has no share count.` });

    const isSale = row.code === "S";
    // Form 4 is due before the end of the second business day after the trade. An absent or empty
    // timeliness element still counts as late when the gap says so (feasibility §6.6), and the
    // flag is recorded so the signal can say it; lateness never drops a row.
    const late = row.timeliness === "L"
      || (row.timeliness == null && context.acceptanceAt && businessDaysBetween(row.date, context.acceptanceAt) > 2);
    const timeliness = late ? "L" : null;
    const kind = isSale ? (planFlag ? "plan_exit" : "open_market_sell") : "open_market_buy";
    const [lead, ...others] = owners;
    const rowKey = `${accession}|${TABLE}|${row.rowIndex}`;
    // A reported price is nullable; the target price stays 0 so the store can fall back to the
    // day's cached close and flag it. Strength is derived here (value tier + role + sale + plan),
    // never authored; the store adds the cluster it alone can see across filings.
    const price = row.price ?? 0;
    const valueUsd = row.price != null ? row.shares * row.price : null;
    const derived = deriveStrength(
      { kind, direction: isSale ? "bearish" : "bullish", value_usd: valueUsd, shares: row.shares, price_usd: row.price, price_at_disclosure: price, plan_flag: planFlag ? 1 : 0, observed_at: context.acceptanceAt },
      { role: lead.role }
    );
    const detailParts = [
      `${described(lead)} ${isSale ? "sold" : "bought"} ${row.shares} ${ticker} shares${row.price != null ? ` at $${row.price}` : " at an unreported price"} on ${row.date}.`,
      `Holding after: ${row.sharesAfter ?? "unreported"} shares, ${row.directOrIndirect === "I" ? "indirect" : "direct"}.`
    ];
    if (row.nature) detailParts.push(`Nature: ${row.nature}.`);
    if (others.length) detailParts.push(`Joint with ${others.map(described).join(", ")}.`);
    if (planFlag && isSale) detailParts.push("Made under a Rule 10b5-1 trading plan.");
    if (late) detailParts.push("Filed late.");

    signals.push({
      external_id: rowKey,
      row_key: rowKey,
      ticker,
      actor_id: ownerActorId(lead),
      lens: "insiders",
      kind,
      direction: isSale ? "bearish" : "bullish",
      title: `${lead.name} ${kind === "plan_exit" ? "10b5-1 plan sale" : isSale ? "open-market sale" : "open-market purchase"}`,
      detail: detailParts.join(" "),
      strength: derived.strength,
      informed_at: row.date,
      observed_at: context.acceptanceAt,
      source_kind: "sec_form4",
      source_ref: `Form ${documentType} ${accession} ${TABLE}[${row.rowIndex}]`,
      source_url: filingUrl(context, issuerCik, accession),
      excerpt: `${row.security || "Security"}: ${row.shares} shares ${row.acquiredDisposed === "A" ? "acquired" : "disposed"}${row.price != null ? ` at $${row.price}` : ""}; owners: ${owners.map(described).join(", ")}.`,
      provenance_quality: 1,
      crowding: inferCrowding({ driftRatio: 0, repeatFilings: 1 }),
      price_at_disclosure: price,
      // The transaction value ticket 07 scores. A null price keeps the target price honest; the
      // store falls back to that day's cached close and sets price_fallback.
      shares: row.shares,
      price_usd: row.price,
      value_usd: valueUsd,
      price_fallback: row.price == null ? 1 : 0,
      cluster_key: null,
      status: "open",
      source: "live",
      as_of: context.acceptanceAt ?? null,
      superseded_by: null,
      withdrawn_at: null,
      co_owner_json: JSON.stringify(others.map((o) => ({ cik: o.cik, name: o.name, role: o.role }))),
      accession,
      table: TABLE,
      row_index: row.rowIndex,
      document_type: documentType,
      plan_flag: planFlag ? 1 : 0,
      timeliness,
      raw_path: context.rawPath ?? null
    });
  }

  if (!signals.length) {
    if (warnings.length) return reject("unknown_code", null, { suffix: warnings.map((w) => w.message).join(" ") });
    return reject("no_supported_rows", null, { suffix: `${rows.length} non-derivative row(s), none P or S.` });
  }

  const filing = {
    accession,
    documentType,
    periodOfReport: textOf(child(root, "periodOfReport")) || null,
    dateOfOriginalSubmission: textOf(child(root, "dateOfOriginalSubmission")) || null,
    issuerCik: issuerCik.padStart(10, "0").slice(-10),
    issuerName: pathValue(root, "issuer", "issuerName") || "",
    ticker,
    planFlag,
    owners,
    rows: rows.length
  };

  return { ok: true, filing, signals, warnings };
}
