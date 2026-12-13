import { Router } from "../router.js";
import { sendShell } from "../http.js";
// Register the built-in sources (and their eligibility rules) before any route scores a row.
import "../sources/index.js";
import * as system from "./system.js";
import * as opportunities from "./opportunities.js";
import * as issuers from "./issuers.js";
import * as signals from "./signals.js";
import * as actors from "./actors.js";
import * as members from "./members.js";
import * as watchlist from "./watchlist.js";
import * as alerts from "./alerts.js";
import * as notes from "./notes.js";
import * as filings from "./filings.js";
import * as ingest from "./ingest.js";
import * as ledger from "./ledger.js";
import * as calibration from "./calibration.js";

export function buildRouter(publicDir, { houseTransport = null } = {}) {
  const router = new Router();
  system.register(router);
  opportunities.register(router);
  issuers.register(router);
  signals.register(router);
  actors.register(router);
  members.register(router, { houseTransport });
  watchlist.register(router);
  alerts.register(router);
  notes.register(router);
  filings.register(router);
  ingest.register(router);
  ledger.register(router);
  calibration.register(router);

  const shell = ({ res }) => sendShell(res, publicDir);
  for (const path of ["/", "/opportunities", "/signals", "/actors", "/watchlist", "/alerts", "/filings", "/ledger", "/methodology", "/api-docs", "/about"]) {
    router.get(path, shell);
  }
  return router;
}
