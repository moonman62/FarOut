import { APP_NAME, APP_TAGLINE, KINDS, LENSES, RATE_LIMIT, TIERS } from "../config.js";
import { currentKey, isLoopback } from "../auth.js";
import { countIssuers, countSignals, dataMeta, getMetaValue, priceHealth, sectors, universeCounts } from "../repo.js";
import { kindParams } from "../scoring.js";
import { sendJson, sendText, sendError } from "../http.js";

export function register(router) {
  router.get("/api/bootstrap", ({ req, res, db }) => {
    if (!isLoopback(req)) return sendError(res, 403, "loopback_only", "Key bootstrap is available on loopback only.");
    sendJson(res, 200, {
      api_key: currentKey(),
      ...dataMeta(db),
      seeded_at: getMetaValue(db, "seeded_at")
    });
  });

  router.get("/health", ({ res, db }) => sendJson(res, 200, { ok: true, ...dataMeta(db) }));

  router.get("/api/v1/meta", ({ res, db }) => {
    const data = dataMeta(db);
    const counts = { issuers: countIssuers(db), signals: countSignals(db) };
    const empty = data.source === "live" && counts.signals === 0;
    sendJson(res, 200, {
      app: APP_NAME,
      tagline: APP_TAGLINE,
      ...data,
      universe: { ...universeCounts(db), last_refresh_at: getMetaValue(db, "universe_refreshed_at") },
      prices: priceHealth(db),
      rate_limit: `${RATE_LIMIT.max}/${RATE_LIMIT.windowMs / 1000}s`,
      lenses: Object.entries(LENSES).map(([id, l]) => ({ id, ...l })),
      kinds: Object.entries(KINDS).map(([id, k]) => {
        const params = kindParams(id, data.methodology_version);
        return { id, lens: k.lens, half_life_days: params.halfLife, expected_move: params.expected, label: k.label };
      }),
      tiers: TIERS,
      sectors: sectors(db),
      counts,
      empty,
      ingest_hint: empty
        ? "The live desk has no filings yet. Run pnpm ingest to poll EDGAR for the committed universe, then reload."
        : null,
      disclaimers: data.demo
        ? [
            "Synthetic demo events on real tickers. Not investment advice.",
            "Scores describe unexploited informed activity, not future prices.",
            "Actor alpha is seeded history, not live performance."
          ]
        : [
            "Live EDGAR Form 4 activity on a bounded universe. Not investment advice.",
            "Scores describe unexploited informed activity, not future prices.",
            "Actor alpha learns from the paper ledger and is thin early."
          ]
    });
  });

  router.get("/openapi.json", ({ res }) => sendJson(res, 200, openapi()));
  router.get("/llms.txt", ({ res, db }) => sendText(res, 200, llms(dataMeta(db).methodology_version)));
}

function llms(version) {
  return `# ${APP_NAME}
${APP_TAGLINE}

Local information-asymmetry desk for US equities. Live is the default: \`FAROUT_MODE=live\` serves real EDGAR Form 4 data from its own database, and \`FAROUT_MODE=demo\` selects the synthetic fixture desk explicitly. Every payload carries \`source\`, \`as_of\` and \`demo\`.

Base: http://127.0.0.1:8787. Auth header: X-API-Key. Key: data/api-key.txt or GET /api/bootstrap.
Methodology: ${version} (docs/SCORING.md).

Live mode means:
- \`demo: false\` and \`source: "live"\` on every payload, with \`as_of\` dating the prices and scores behind it.
- Live briefs cite the ingest run in \`ingest_run\` and name a \`partial\` run as partial, so an interrupted night is visible in the evidence.
- A live brief cannot cite demo rows; rows from the other source mode are counted in \`unknowns\`, not scored.
- Live \`unknowns\` state unpriced days (outcomes wait rather than guess), superseded or withdrawn filings and actors below the five-cohort floor.
- \`calibration\` rows from the pre-go-live backfill inform priors and half-lives but never open a forward-ledger cohort or a watchlist alert.

The paper ledger is forward-only and pre-registered (ADR-0006): two unlevered books, next-close entries, 5- and 20-day cohorts, 15 bps costs, excess against SPY and a sector ETF. It is read-only through the API; the rules version is on every response and a rules change restarts the count. The success read opens at 60 trading days against fixed thresholds; the kill clock runs to 120.

Read this first:
- GET /api/v1/meta
- GET /api/v1/opportunities?min_aix=58&limit=20
- GET /api/v1/issuers/{ticker}/brief
- GET /api/v1/ledger (live only) and /api/v1/ledger/{books,cohorts}
- GET /api/v1/ingest/status and /api/v1/filings (how fresh the evidence is, what was rejected; \`sources[]\` separates an EDGAR failure from a House one)
- GET /api/v1/calibration (pre-go-live role evidence; no forward ledger rows)

For every candidate, read \`unknowns\` before \`facts\`, carry \`provenance[].source_url\` and \`observed_at\`, and re-fetch before acting. AIX decays with age and price drift; it is not a forecast. The ledger is paper, equal weight and pre-registered; \`success_read\` and \`kill_clock\` are the verdict, and thin samples say so.

Retention: raw XML is pruned after 90 days. Signals, price bars, filings inbox and the ledger stay forever, and every signal keeps its accession and SEC provenance URL after the local file is gone. A document still cited by an open pick or cohort is never pruned.

Endpoints: /api/v1/{meta,opportunities,issuers,signals,actors,members,watchlist,alerts,notes,filings,ledger,ingest,calibration}. Writes are JSON.

The live desk ingests nightly at 23:30 New York. Read ingest health at GET /api/v1/ingest/status (last run, last success, rejects, throttle). Throttle recovery and the success read are in docs/RUNBOOK.md; a throttled run resumes with \`pnpm ingest:resume\`.
`;
}

function openapi() {
  const ok = (schema) => ({ "200": { description: "OK", content: { "application/json": { schema } } } });
  const err = { description: "Error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
  return {
    openapi: "3.1.0",
    info: {
      title: `${APP_NAME} API`,
      version: "1.0.0",
      description: "Information-asymmetry signals, dossiers, agent briefs and the paper ledger. Live or demo by FAROUT_MODE; every payload says which, dates itself with `as_of` and carries the methodology version."
    },
    servers: [{ url: "http://127.0.0.1:8787" }],
    security: [{ ApiKey: [] }],
    paths: {
      "/api/v1/meta": { get: { summary: "Universe, lenses, kinds, tiers, disclaimers", responses: { 200: { description: "OK" }, 401: err } } },
      "/api/v1/opportunities": {
        get: {
          summary: "Ranked asymmetry opportunities",
          parameters: [
            { name: "lens", in: "query", schema: { enum: ["insiders", "disclosures", "positioning"] } },
            { name: "tier", in: "query", schema: { enum: TIERS.map((t) => t.id) } },
            { name: "direction", in: "query", schema: { enum: ["bullish", "bearish", "neutral"] } },
            { name: "sector", in: "query", schema: { type: "string" } },
            { name: "q", in: "query", schema: { type: "string" } },
            { name: "min_aix", in: "query", schema: { type: "integer" } },
            { name: "sort", in: "query", schema: { enum: ["aix", "freshness", "lag"] } },
            { name: "limit", in: "query", schema: { type: "integer", maximum: 100 } },
            { name: "offset", in: "query", schema: { type: "integer" } }
          ],
          responses: { ...ok({ type: "object", properties: { items: { type: "array", items: { $ref: "#/components/schemas/Opportunity" } }, total: { type: "integer" }, methodology_version: { type: "string" } } }), 401: err }
        }
      },
      "/api/v1/issuers": { get: { summary: "Issuer list", responses: { ...ok({ type: "object" }), 401: err } } },
      "/api/v1/issuers/{ticker}": { get: { summary: "Full dossier", parameters: [{ name: "ticker", in: "path", required: true, schema: { type: "string" } }], responses: { ...ok({ $ref: "#/components/schemas/Dossier" }), 404: err, 401: err } } },
      "/api/v1/issuers/{ticker}/brief": { get: { summary: "Agent brief with facts, counters and unknowns", parameters: [{ name: "ticker", in: "path", required: true, schema: { type: "string" } }], responses: { ...ok({ $ref: "#/components/schemas/Brief" }), 404: err, 401: err } } },
      "/api/v1/signals": { get: { summary: "Filtered signal feed", responses: { ...ok({ type: "object" }), 401: err } } },
      "/api/v1/actors": { get: { summary: "Actor leaderboard", responses: { ...ok({ type: "object" }), 401: err } } },
      "/api/v1/actors/{id}/resolve": {
        post: {
          summary: "Promote an unresolved queued actor onto an official member and re-evaluate its rows",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: { content: { "application/json": { schema: { type: "object", required: ["bioguide_id"], properties: { bioguide_id: { type: "string" } } } } } },
          responses: { ...ok({ type: "object" }), 400: err, 404: err, 409: err, 401: err }
        }
      },
      "/api/v1/members": {
        get: {
          summary: "Official member list, or a name search for the identity picker",
          parameters: [{ name: "q", in: "query", schema: { type: "string" } }],
          responses: { ...ok({ type: "object" }), 401: err }
        }
      },
      "/api/v1/members/refresh": { post: { summary: "Refresh the official member list and committees now", responses: { ...ok({ type: "object" }), 401: err, 502: err, 503: err } } },
      "/api/v1/watchlist": {
        get: { summary: "Watchlist with current scores", responses: { ...ok({ type: "object" }), 401: err } },
        post: { summary: "Track a ticker", requestBody: { content: { "application/json": { schema: { type: "object", required: ["ticker"], properties: { ticker: { type: "string" }, note: { type: "string" } } } } } }, responses: { 201: { description: "Created" }, 400: err, 401: err } }
      },
      "/api/v1/watchlist/{ticker}": { delete: { summary: "Untrack", parameters: [{ name: "ticker", in: "path", required: true, schema: { type: "string" } }], responses: { 204: { description: "Removed" }, 404: err } } },
      "/api/v1/alerts": { get: { summary: "Watchlist alerts", responses: { ...ok({ type: "object" }), 401: err } } },
      "/api/v1/alerts/read": { post: { summary: "Mark alerts read", responses: { ...ok({ type: "object" }), 401: err } } },
      "/api/v1/notes": { post: { summary: "Add a desk note", responses: { 201: { description: "Created" }, 400: err } } },
      "/api/v1/notes/{id}": { delete: { summary: "Delete a note", parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }], responses: { 204: { description: "Deleted" }, 404: err } } },
      "/api/v1/filings": {
        get: {
          summary: "Filing inbox with parse state, rejection reasons and amendment/deletion links",
          parameters: [
            { name: "state", in: "query", schema: { enum: ["fetched", "parsed", "needs_ocr", "rejected", "superseded", "deleted"] } },
            { name: "ticker", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", maximum: 100 } },
            { name: "offset", in: "query", schema: { type: "integer" } }
          ],
          responses: { ...ok({ type: "object" }), 401: err }
        }
      },
      "/api/v1/filings/queue": {
        get: {
          summary: "Unresolved filer queue: reason, printed filer and official candidates",
          parameters: [
            { name: "state", in: "query", schema: { enum: ["open", "resolved"] } },
            { name: "limit", in: "query", schema: { type: "integer", maximum: 200 } }
          ],
          responses: { ...ok({ type: "object" }), 401: err }
        }
      },
      "/api/v1/filings/queue/{id}/resolve": {
        post: {
          summary: "Resolve one queue row onto an official bioguide id",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
          requestBody: { content: { "application/json": { schema: { type: "object", required: ["bioguide_id"], properties: { bioguide_id: { type: "string" } } } } } },
          responses: { ...ok({ type: "object" }), 400: err, 404: err, 409: err, 401: err }
        }
      },
      "/api/v1/ingest/status": {
        get: {
          summary: "Ingest health: last run, last success, per-source health, counts and current errors",
          responses: { ...ok({ type: "object" }), 401: err }
        }
      },
      "/api/v1/ledger": {
        get: {
          summary: "Paper ledger: rules version, counts, metrics, five 60-day thresholds, kill clock and corrections",
          responses: { ...ok({ $ref: "#/components/schemas/LedgerSummary" }), 401: err }
        }
      },
      "/api/v1/ledger/books": {
        get: {
          summary: "Long and short paper books with entry, outcome and unpriced state",
          parameters: [
            { name: "side", in: "query", schema: { enum: ["long", "short"] } },
            { name: "state", in: "query", schema: { enum: ["all", "open", "closed", "unpriced", "superseded"] } },
            { name: "limit", in: "query", schema: { type: "integer", maximum: 200 } }
          ],
          responses: { ...ok({ type: "object" }), 401: err }
        }
      },
      "/api/v1/ledger/cohorts": {
        get: {
          summary: "Cohorts with horizon, outcome and unpriced state",
          parameters: [
            { name: "horizon", in: "query", schema: { enum: [5, 20] } },
            { name: "state", in: "query", schema: { enum: ["all", "open", "closed", "unpriced", "superseded"] } },
            { name: "limit", in: "query", schema: { type: "integer", maximum: 200 } }
          ],
          responses: { ...ok({ type: "object" }), 401: err }
        }
      }
    },
    components: {
      securitySchemes: { ApiKey: { type: "apiKey", in: "header", name: "X-API-Key" } },
      schemas: {
        Error: { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" } } } } },
        LedgerThreshold: {
          type: "object",
          properties: {
            id: { type: "string" }, label: { type: "string" }, unit: { type: "string" },
            target: { type: "number" }, comparator: { type: "string" }, value: { type: ["number", "null"] },
            n: { type: "integer" }, thin: { type: "boolean" }, met: { type: "boolean" },
            progress: { type: ["number", "null"] }
          }
        },
        LedgerSummary: {
          type: "object",
          properties: {
            source: { type: "string", enum: ["live", "demo"] }, as_of: { type: ["string", "null"] },
            demo: { type: "boolean" }, available: { type: "boolean" },
            rules_version: { type: "string" }, paper: { type: "boolean" }, equal_weight: { type: "boolean" },
            thin_sample: { type: "integer" }, counts: { type: "object" }, metrics: { type: "object" },
            success_read: {
              type: "object",
              properties: {
                window_days: { type: "integer" }, ready: { type: "boolean" },
                status: { type: "string", enum: ["pending", "pass", "miss"] },
                met_count: { type: "integer" },
                thresholds: { type: "array", items: { $ref: "#/components/schemas/LedgerThreshold" } }
              }
            },
            kill_clock: { type: "object" }, corrections: { type: "array", items: { type: "object" } }
          }
        },
        Opportunity: {
          type: "object",
          properties: {
            ticker: { type: "string" }, name: { type: "string" }, sector: { type: "string" },
            aix: { type: "integer", minimum: 0, maximum: 100 }, tier: { type: "string" },
            direction: { type: "string" }, confidence: { type: "number" }, consensus_gap: { type: "integer" },
            signal_count: { type: "integer" }, lenses: { type: "array", items: { type: "string" } },
            top_signal: { type: "string" }, components: { type: "object" }, reasons: { type: "array", items: { type: "string" } },
            priced_since: { type: "number" }, methodology_version: { type: "string" },
            source: { type: "string", enum: ["live", "demo"] }, as_of: { type: ["string", "null"] }, demo: { type: "boolean" }
          }
        },
        Brief: {
          type: "object",
          properties: {
            ticker: { type: "string" }, thesis: { type: "string" }, facts: { type: "array", items: { type: "string" } },
            counters: { type: "array", items: { type: "string" } }, unknowns: { type: "array", items: { type: "string" } },
            questions_for_agent: { type: "array", items: { type: "string" } }, provenance: { type: "array", items: { type: "object" } },
            ingest_run: { type: ["object", "null"], properties: { run_id: { type: "integer" }, status: { type: "string" }, partial: { type: "boolean" } } },
            demo: { type: "boolean" }, source: { type: "string", enum: ["live", "demo"] }, as_of: { type: ["string", "null"] }, methodology_version: { type: "string" }
          }
        },
        Dossier: { type: "object", properties: { ticker: { type: "string" }, score: { $ref: "#/components/schemas/Opportunity" }, signals: { type: "array", items: { type: "object" } }, brief: { $ref: "#/components/schemas/Brief" } } }
      }
    }
  };
}
