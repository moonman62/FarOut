let apiKey = sessionStorage.getItem("farout.key") || "";

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function bootstrap() {
  const res = await fetch("/api/bootstrap");
  if (!res.ok) throw new ApiError(res.status, "bootstrap_failed", "Cannot bootstrap the local API.");
  const data = await res.json();
  apiKey = data.api_key;
  sessionStorage.setItem("farout.key", apiKey);
  return data;
}

export async function request(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { "X-API-Key": apiKey, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  if (res.status === 401) {
    await bootstrap();
    return request(path, { method, body });
  }
  if (res.status === 204) return null;
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? "request_failed", data?.error?.message ?? `Request failed (${res.status}).`);
  return data;
}

export const api = {
  meta: () => request("/api/v1/meta"),
  opportunities: (q = {}) => request(`/api/v1/opportunities?${new URLSearchParams(clean(q))}`),
  signals: (q = {}) => request(`/api/v1/signals?${new URLSearchParams(clean(q))}`),
  issuers: (q = {}) => request(`/api/v1/issuers?${new URLSearchParams(clean(q))}`),
  dossier: (ticker) => request(`/api/v1/issuers/${encodeURIComponent(ticker)}`),
  brief: (ticker) => request(`/api/v1/issuers/${encodeURIComponent(ticker)}/brief`),
  actors: (q = {}) => request(`/api/v1/actors?${new URLSearchParams(clean(q))}`),
  actor: (id) => request(`/api/v1/actors/${encodeURIComponent(id)}`),
  watchlist: () => request("/api/v1/watchlist"),
  watch: (ticker, note) => request("/api/v1/watchlist", { method: "POST", body: { ticker, note } }),
  unwatch: (ticker) => request(`/api/v1/watchlist/${encodeURIComponent(ticker)}`, { method: "DELETE" }),
  alerts: (unreadOnly = false) => request(`/api/v1/alerts?unread_only=${unreadOnly}`),
  readAlerts: (payload) => request("/api/v1/alerts/read", { method: "POST", body: payload }),
  addNote: (payload) => request("/api/v1/notes", { method: "POST", body: payload }),
  deleteNote: (id) => request(`/api/v1/notes/${id}`, { method: "DELETE" }),
  filings: (q = {}) => request(`/api/v1/filings?${new URLSearchParams(clean(q))}`),
  filingsQueue: (q = {}) => request(`/api/v1/filings/queue?${new URLSearchParams(clean(q))}`),
  resolveQueueRow: (id, bioguideId) => request(`/api/v1/filings/queue/${id}/resolve`, {
    method: "POST", body: { bioguide_id: bioguideId }
  }),
  resolveActor: (id, bioguideId) => request(`/api/v1/actors/${encodeURIComponent(id)}/resolve`, {
    method: "POST", body: { bioguide_id: bioguideId }
  }),
  members: (q = {}) => request(`/api/v1/members?${new URLSearchParams(clean(q))}`),
  refreshMembers: () => request("/api/v1/members/refresh", { method: "POST" }),
  ledger: () => request("/api/v1/ledger"),
  ledgerBooks: (q = {}) => request(`/api/v1/ledger/books?${new URLSearchParams(clean(q))}`),
  ledgerCohorts: (q = {}) => request(`/api/v1/ledger/cohorts?${new URLSearchParams(clean(q))}`),
  ingestStatus: () => request("/api/v1/ingest/status")
};

function clean(q) {
  return Object.fromEntries(Object.entries(q).filter(([, v]) => v !== "" && v != null));
}

export function currentKey() {
  return apiKey;
}
