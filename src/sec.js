// The SEC transport. Narrow by design: submissions by CIK and the raw XML of one accession.
// Every request declares the contact User-Agent and waits out a one-second interval; 403/429
// and 5xx are retried with exponential backoff. Tests inject `fetchImpl` and a fake clock.

import {
  SEC_ARCHIVE_URL,
  SEC_BACKOFF_MS,
  SEC_COMPANYCONCEPT_URL,
  SEC_DAILY_INDEX_URL,
  SEC_MAX_ATTEMPTS,
  SEC_MIN_REQUEST_INTERVAL_MS,
  SEC_SUBMISSIONS_URL
} from "./config.js";
import { requireContact, secUserAgent } from "./contact.js";

const REQUEST_TIMEOUT_MS = 20_000;
const SUBMISSIONS_ACCEPT = "application/json";

/** A failed SEC request that carries its HTTP status so callers can tolerate 403/404. */
export class SecTransportError extends Error {
  constructor(status, message, { url } = {}) {
    super(message);
    this.name = "SecTransportError";
    this.status = status;
    this.url = url ?? null;
  }
}

const padCik = (cik) => String(cik ?? "").replace(/\D/g, "").padStart(10, "0").slice(-10);
const accessionDigits = (accession) => String(accession ?? "").replace(/-/g, "");

export function submissionsUrl(cik) {
  return `${SEC_SUBMISSIONS_URL}CIK${padCik(cik)}.json`;
}

export function accessionDirectoryUrl(cik, accession) {
  return `${SEC_ARCHIVE_URL}${Number(padCik(cik))}/${accessionDigits(accession)}/`;
}

/** The company-concept URL for one issuer and tag; the float proxy uses the `dei` taxonomy. */
export function companyConceptUrl(cik, taxonomy = "dei", tag = "EntityCommonStockSharesOutstanding") {
  return `${SEC_COMPANYCONCEPT_URL}CIK${padCik(cik)}/${taxonomy}/${tag}.json`;
}

const dayParts = (day) => {
  const [year, month] = String(day).split("-").map(Number);
  return { year, quarter: Math.floor((month - 1) / 3) + 1, digits: String(day).replace(/-/g, "") };
};

export function companyIndexUrl(day) {
  const { year, quarter, digits } = dayParts(day);
  return `${SEC_DAILY_INDEX_URL}${year}/QTR${quarter}/company.${digits}.idx`;
}

export function dailyIndexJsonUrl(day) {
  const { year, quarter, digits } = dayParts(day);
  return `${SEC_DAILY_INDEX_URL}${year}/QTR${quarter}/index.${digits}.json`;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Build a paced transport. The real world uses global fetch and wall-clock time; tests pass
 * `fetchImpl`, `now` and `sleep`.
 */
export function createSecTransport({
  fetchImpl = globalThis.fetch,
  userAgent = null,
  minIntervalMs = SEC_MIN_REQUEST_INTERVAL_MS,
  maxAttempts = SEC_MAX_ATTEMPTS,
  backoffMs = SEC_BACKOFF_MS,
  now = () => Date.now(),
  sleep = defaultSleep
} = {}) {
  if (typeof fetchImpl !== "function") throw new Error("The SEC transport needs a fetch implementation.");
  // An unset contact refuses here, so no request can leave with a placeholder identity.
  const agent = userAgent ?? secUserAgent(requireContact());
  if (!agent) throw new Error("The SEC transport needs a declared User-Agent.");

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
        lastError = new SecTransportError(0, `Network error for ${url}: ${err.message}`, { url });
      }

      if (response) {
        if (response.ok) return response;
        lastError = new SecTransportError(response.status, `HTTP ${response.status} for ${url}`, { url });
        const retryable = response.status === 403 || response.status === 429 || response.status >= 500;
        if (!retryable) throw lastError;
      }

      if (attempt < maxAttempts) await sleep(backoffMs * 2 ** (attempt - 1));
    }
    throw lastError;
  }

  async function json(url) {
    const response = await request(url, SUBMISSIONS_ACCEPT);
    const body = await response.json();
    if (!body || typeof body !== "object") throw new SecTransportError(response.status, `Malformed JSON from ${url}`, { url });
    return body;
  }

  return {
    /** Documented total of requests issued; useful for a dry-run report. */
    requests,
    submissions: (cik) => json(submissionsUrl(cik)),
    /** One company concept, or null when the issuer has never reported it (404/403). */
    async companyConcept(cik, taxonomy, tag) {
      try {
        return await json(companyConceptUrl(cik, taxonomy, tag));
      } catch (err) {
        if (err.status === 404 || err.status === 403) return null;
        throw err;
      }
    },
    /** One older submissions history page from `filings.files[]`, named verbatim by EDGAR. */
    submissionsPage: (cik, name) => json(`${SEC_SUBMISSIONS_URL}${name}`),
    accessionIndex: (cik, accession) => json(`${accessionDirectoryUrl(cik, accession)}index.json`),

    /** The day's company index text, or null when it has not been built (404/403). */
    async companyIndex(day) {
      try {
        const response = await request(companyIndexUrl(day), "text/plain");
        return await response.text();
      } catch (err) {
        if (err.status === 404 || err.status === 403) return null;
        throw err;
      }
    },

    /** The undocumented JSON index fallback, or null when it is absent too. */
    async dailyIndexJson(day) {
      try {
        return await json(dailyIndexJsonUrl(day));
      } catch (err) {
        if (err.status === 404 || err.status === 403) return null;
        throw err;
      }
    },

    /**
     * The raw XML of one accession, never the rendered XSL copy. An accession directory that
     * holds no XML returns nulls so the caller can record an `absent_xml` rejection.
     */
    async fetchAccession(cik, accession) {
      const index = await json(`${accessionDirectoryUrl(cik, accession)}index.json`);
      const items = Array.isArray(index?.directory?.item) ? index.directory.item : [];
      const candidates = items
        .map((item) => ({ name: String(item?.name ?? ""), type: String(item?.type ?? "") }))
        .filter((item) => /\.xml$/i.test(item.name) && !item.name.includes("xslF345"));
      const chosen = candidates.find((item) => item.type === "4" || item.type === "4/A") ?? candidates[0];
      if (!chosen) return { xml: null, name: null, url: null };

      const url = `${accessionDirectoryUrl(cik, accession)}${chosen.name}`;
      const response = await request(url, "application/xml, text/xml, text/plain");
      return { xml: await response.text(), name: chosen.name, url };
    }
  };
}
