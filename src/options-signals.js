// OCC classification, pure over parsed observations and the stored baseline.
//
// Unusual volume is measured against the symbol's own 20-session median, never against raw size: a
// side must reach four times its median, add open interest and clear 500 contracts before it is a
// signal. Calls read bullish and puts bearish. A symbol with fewer than twenty prior sessions is a
// cold start and emits nothing — there is no median yet, so any multiple would be authored.
//
// Skew is the second, weaker read: the put/call open-interest ratio inside a ten-percent band
// around spot, with series inside two days of expiry excluded because their collapse is calendar,
// not positioning. It needs a spot and at least two contracts and twenty open contracts on each
// side. When either is missing the day is volume-only and the reason is carried on the inbox and
// on every signal, so a thin print is never silently read as neutral positioning.
//
// The module owns no I/O. The source supplies the parsed report and the prior sessions.

/** The median window, in prior sessions. */
export const BASELINE_SESSIONS = 20;
/** A side must trade this multiple of its 20-session median. */
export const MIN_VOLUME_MULTIPLE = 4;
/** The absolute contract floor, so a quiet micro-name is not a multiples story. */
export const MIN_CONTRACTS = 500;
/** The moneyness band around spot, as a fraction either side. */
export const SKEW_BAND = 0.1;
/** A series inside this many calendar days of expiry makes the skew calendar noise. */
export const SKEW_MIN_DTE_DAYS = 2;
/** At least this many live contracts on each side must sit inside the band. */
export const SKEW_MIN_CONTRACTS = 2;
/** And at least this much open interest on each side, so two dead strikes are not coverage. */
export const SKEW_MIN_OI = 20;
/** Put/call ratios within this fraction of one are neutral. */
export const SKEW_NEUTRAL_BAND = 0.1;

const DAY_MS = 86_400_000;
const round2 = (value) => Math.round(value * 100) / 100;

export function median(values) {
  const numbers = (values ?? []).map(Number).filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!numbers.length) return null;
  const middle = Math.floor(numbers.length / 2);
  return numbers.length % 2 ? numbers[middle] : (numbers[middle - 1] + numbers[middle]) / 2;
}

/** One side's volume fact, or null before any floor. */
function volumeFact(side, { volume, medianVolume, openInterest, priorOpenInterest }) {
  const traded = Number(volume);
  const medianValue = Number(medianVolume);
  const oi = Number(openInterest);
  const priorOi = Number(priorOpenInterest);
  if (!Number.isFinite(traded) || traded < MIN_CONTRACTS) return null;
  if (!Number.isFinite(medianValue) || medianValue <= 0) return null;
  const ratio = traded / medianValue;
  if (ratio < MIN_VOLUME_MULTIPLE) return null;
  if (!Number.isFinite(oi) || !Number.isFinite(priorOi) || oi <= priorOi) return null;
  return {
    side,
    kind: side === "C" ? "unusual_call_volume" : "unusual_put_volume",
    direction: side === "C" ? "bullish" : "bearish",
    volume: traded,
    median: medianValue,
    ratio: round2(ratio),
    open_interest: oi,
    prior_open_interest: priorOi
  };
}

/**
 * The moneyness skew read. `available` is false with a reason whenever spot or coverage cannot
 * carry it; otherwise a directional `ratio` (dominant side over the other) or a neutral direction.
 */
export function skewFromSeries(series, spot, reportDate) {
  const price = Number(spot);
  const at = Date.parse(`${reportDate}T00:00:00.000Z`);
  if (!Number.isFinite(price) || price <= 0) {
    return { available: false, reason: "skew unavailable: no spot for the report session" };
  }
  if (!Number.isFinite(at)) {
    return { available: false, reason: "skew unavailable: no report session" };
  }

  const low = price * (1 - SKEW_BAND);
  const high = price * (1 + SKEW_BAND);
  const inBand = (series ?? []).filter((row) => {
    const strike = Number(row?.strike);
    const expiry = Date.parse(`${row?.expiry}T00:00:00.000Z`);
    if (!Number.isFinite(strike) || !Number.isFinite(expiry)) return false;
    if (strike < low || strike > high) return false;
    return (expiry - at) / DAY_MS >= SKEW_MIN_DTE_DAYS;
  });

  const callContracts = inBand.filter((row) => Number(row.call_oi) > 0);
  const putContracts = inBand.filter((row) => Number(row.put_oi) > 0);
  const callOi = callContracts.reduce((n, row) => n + Number(row.call_oi), 0);
  const putOi = putContracts.reduce((n, row) => n + Number(row.put_oi), 0);

  if (callContracts.length < SKEW_MIN_CONTRACTS || putContracts.length < SKEW_MIN_CONTRACTS
    || callOi < SKEW_MIN_OI || putOi < SKEW_MIN_OI) {
    return {
      available: false,
      reason: `skew unavailable: ${callContracts.length} call and ${putContracts.length} put contract(s) `
        + `within ±${SKEW_BAND * 100}% of spot (need ${SKEW_MIN_CONTRACTS} each and ${SKEW_MIN_OI} open contracts a side)`
    };
  }

  const putCall = putOi / callOi;
  if (Math.abs(putCall - 1) < SKEW_NEUTRAL_BAND) {
    return {
      available: true,
      direction: null,
      ratio: 1,
      call_oi: callOi,
      put_oi: putOi,
      reason: `skew neutral at ${round2(putCall)} puts per call within ±${SKEW_BAND * 100}% of spot`
    };
  }
  const direction = putCall > 1 ? "bearish" : "bullish";
  const ratio = putCall > 1 ? putCall : 1 / putCall;
  return {
    available: true,
    direction,
    ratio: round2(ratio),
    call_oi: callOi,
    put_oi: putOi,
    reason: `skew ${direction}: ${putOi} put against ${callOi} call open contracts within `
      + `±${SKEW_BAND * 100}% of spot (${round2(ratio)}×)`
  };
}

/**
 * Classify one parsed report against its prior sessions. Returns the signal facts (empty on a cold
 * start or a quiet day) and the evidence note the store keeps on the inbox.
 */
export function classifyOptions({ report, prior = [] }) {
  const cutoff = report?.report_date;
  const history = (prior ?? [])
    .filter((row) => row && (!cutoff || String(row.report_date) < String(cutoff)))
    .slice(0, BASELINE_SESSIONS);
  const skew = skewFromSeries(report?.series, report?.spot, cutoff);

  if (history.length < BASELINE_SESSIONS) {
    return {
      signals: [],
      skew,
      note: `cold start: ${history.length} of ${BASELINE_SESSIONS} prior sessions, no median baseline. ${skew.reason}`
    };
  }

  const latest = history[0];
  const call = volumeFact("C", {
    volume: report.call_volume,
    medianVolume: median(history.map((row) => row.call_volume)),
    openInterest: report.call_open_interest,
    priorOpenInterest: latest.call_open_interest
  });
  const put = volumeFact("P", {
    volume: report.put_volume,
    medianVolume: median(history.map((row) => row.put_volume)),
    openInterest: report.put_open_interest,
    priorOpenInterest: latest.put_open_interest
  });

  const volumeSignals = [call, put].filter(Boolean);
  const signals = [...volumeSignals];
  if (skew.available && skew.direction) {
    signals.push({
      side: "SKEW",
      kind: skew.direction === "bullish" ? "options_skew_bullish" : "options_skew_bearish",
      direction: skew.direction,
      ratio: skew.ratio,
      call_oi: skew.call_oi,
      put_oi: skew.put_oi
    });
  }
  for (const signal of signals) signal.skew_note = skew.reason;

  const volumeNote = volumeSignals.length
    ? `${volumeSignals.length} side(s) past four times the 20-session median`
    : "no side past four times the 20-session median";
  return { signals, skew, note: `${volumeNote}. ${skew.reason}` };
}
