import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { APP_NAME, DB_PATH, HOST, MODE, PORT } from "./config.js";
import { openDb } from "./db.js";
import { countIssuers } from "./repo.js";
import { createHouseTransport } from "./house.js";
import { initKey, presentedKey, rateLimit, safeEqual, currentKey } from "./auth.js";
import { buildRouter } from "./routes/index.js";
import { sendError, servePublic, sendShell } from "./http.js";

const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));

export function createApp({ db, houseTransport = null }) {
  const router = buildRouter(PUBLIC_DIR, { houseTransport });
  return createServer(async (req, res) => {
    const url = new URL(req.url, "http://local");
    const pathname = url.pathname;

    const matched = router.match(req.method, pathname);

    if (pathname.startsWith("/api/") && !matched) {
      return sendError(res, 404, "not_found", `No route ${req.method} ${pathname}.`);
    }

    if (pathname.startsWith("/api/v1/")) {
      if (!safeEqual(presentedKey(req, url), currentKey())) {
        return sendError(res, 401, "unauthorized", "Send X-API-Key. Read the key from data/api-key.txt or GET /api/bootstrap.", { "WWW-Authenticate": "ApiKey" });
      }
      const limited = rateLimit(req);
      if (!limited.ok) {
        return sendError(res, 429, "rate_limited", `Too many requests. Retry in ${limited.retryAfter}s.`, { "Retry-After": String(limited.retryAfter) });
      }
    }

    if (matched && matched.handler) {
      try {
        await matched.handler({ req, res, url, params: matched.params, db, houseTransport });
      } catch (err) {
        if (res.headersSent) return res.end();
        const status = err.status ?? 500;
        if (status >= 500) console.error(`[${new Date().toISOString()}] ${req.method} ${pathname}`, err);
        sendError(res, status, status >= 500 ? "internal_error" : "bad_request", status >= 500 ? "Unexpected server error." : err.message);
      }
      return;
    }

    if (req.method === "GET" || req.method === "HEAD") {
      if (servePublic(req, res, PUBLIC_DIR)) return;
      const accept = req.headers.accept ?? "";
      if (accept.includes("text/html")) {
        try {
          return sendShell(res, PUBLIC_DIR);
        } catch {
          return sendError(res, 500, "shell_missing", "index.html is missing.");
        }
      }
    }
    sendError(res, 404, "not_found", "Not found.");
  });
}

function main() {
  let db;
  try {
    db = openDb(DB_PATH, { mode: MODE });
  } catch (err) {
    console.error(`Cannot open database at ${DB_PATH}:`, err.message);
    process.exit(1);
  }
  if (MODE === "demo" && countIssuers(db) === 0) {
    console.error(`Demo database at ${DB_PATH} is empty. Run: pnpm seed`);
    db.close();
    process.exit(1);
  }

  initKey();
  let houseTransport = null;
  try { houseTransport = createHouseTransport(); } catch { /* refresh reports the missing contact */ }
  const server = createApp({ db, houseTransport });

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(`Port ${PORT} is busy. Set FAROUT_PORT to another port.`);
      db.close();
      process.exit(1);
    }
    throw err;
  });

  server.listen(PORT, HOST, () => {
    const shown = HOST === "0.0.0.0" ? "127.0.0.1" : HOST;
    const actualPort = server.address().port;
    const modeLabel = MODE === "live" ? "live desk, EDGAR" : "demo data";
    console.log(`${APP_NAME} listening on http://${shown}:${actualPort}  (${modeLabel})`);
    console.log(`Mode: ${MODE}. Database: ${DB_PATH}`);
    if (MODE === "live" && countIssuers(db) === 0) console.log("Live desk is empty. Run: pnpm ingest");
    console.log(`API key file: ${new URL("../data/api-key.txt", import.meta.url).pathname}`);
    console.log("Loopback only by default. Press Ctrl+C to stop.");
  });

  const stop = () => {
    server.close(() => { db.close(); process.exit(0); });
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

export const config = { DB_PATH, HOST, PORT, PUBLIC_DIR };

if (process.argv[1] && process.argv[1].endsWith("server.js")) main();
