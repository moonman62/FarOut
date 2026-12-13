// US equity market calendar, in New York time. Pure: no I/O, no clock.
//
// Scheduled ingest exits cheaply when the market is shut, so a nightly job that lands on a
// weekend or a federal holiday makes no SEC request at all. Fixed-date holidays use the same
// observed-day shift the exchanges use (Saturday -> Friday, Sunday -> Monday).

const DAY_MS = 86_400_000;

const ET = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});

/** The New York calendar date of an instant, `YYYY-MM-DD`. */
export function etDate(now) {
  return ET.format(now instanceof Date ? now : new Date(now));
}

const isoOf = (date) => date.toISOString().slice(0, 10);

/** Shift a Saturday to Friday and a Sunday to Monday, as the exchange calendar does. */
function observed(year, monthIndex, day) {
  const date = new Date(Date.UTC(year, monthIndex, day));
  if (date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() - 1);
  else if (date.getUTCDay() === 0) date.setUTCDate(date.getUTCDate() + 1);
  return date;
}

/** nth (1-based) weekday of a month; weekday is 0=Sunday. */
function nthWeekday(year, monthIndex, weekday, n) {
  const date = new Date(Date.UTC(year, monthIndex, 1));
  const offset = (weekday - date.getUTCDay() + 7) % 7;
  date.setUTCDate(1 + offset + (n - 1) * 7);
  return date;
}

/** Last weekday of a month; weekday is 0=Sunday. */
function lastWeekday(year, monthIndex, weekday) {
  const date = new Date(Date.UTC(year, monthIndex + 1, 0));
  const offset = (date.getUTCDay() - weekday + 7) % 7;
  date.setUTCDate(date.getUTCDate() - offset);
  return date;
}

/** Easter Sunday, Anonymous Gregorian algorithm. */
function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 444);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

const cache = new Map();

function holidaysFor(year) {
  if (cache.has(year)) return cache.get(year);
  const days = new Map();
  const put = (date, name) => days.set(isoOf(date), name);

  put(observed(year, 0, 1), "New Year's Day");
  put(nthWeekday(year, 0, 1, 3), "Martin Luther King Jr. Day");
  put(nthWeekday(year, 1, 1, 3), "Presidents' Day");
  put(new Date(easterSunday(year).getTime() - 2 * DAY_MS), "Good Friday");
  put(lastWeekday(year, 4, 1), "Memorial Day");
  if (year >= 2022) put(observed(year, 5, 19), "Juneteenth");
  put(observed(year, 6, 4), "Independence Day");
  put(nthWeekday(year, 8, 1, 1), "Labor Day");
  put(nthWeekday(year, 10, 4, 4), "Thanksgiving Day");
  put(observed(year, 11, 25), "Christmas Day");
  // New Year's Day of the following year can be observed on December 31 of this one.
  const nextNewYear = observed(year + 1, 0, 1);
  if (nextNewYear.getUTCFullYear() === year) put(nextNewYear, "New Year's Day");

  cache.set(year, days);
  return days;
}

/**
 * Why the market is shut at `now`, or `null` when it is open.
 * @returns {{code:"weekend"|"holiday", message:string}|null}
 */
export function marketClosedReason(now) {
  const date = etDate(now);
  const [year, month, day] = date.split("-").map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  if (weekday === 0 || weekday === 6) return { code: "weekend", message: "Weekend." };

  const holiday = holidaysFor(year).get(date);
  if (holiday) return { code: "holiday", message: `Holiday: ${holiday}.` };
  return null;
}

/* ------------------------------------------------- ledger scheduling */

const addDay = (day, n = 1) => new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** A regular trading session: a weekday that is not an observed exchange holiday. */
export function isTradingDay(day) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && marketClosedReason(new Date(`${day}T17:00:00Z`)) === null;
}

/** The next trading session strictly after `day`; the ledger's next-entry date. */
export function nextTradingDay(day) {
  let cursor = day;
  for (let guard = 0; guard < 10; guard++) {
    cursor = addDay(cursor);
    if (isTradingDay(cursor)) return cursor;
  }
  throw new Error(`No trading day found within ten days of ${day}.`);
}

/** The prior completed session strictly before `day`; OCC's published report date. */
export function previousTradingDay(day) {
  let cursor = day;
  for (let guard = 0; guard < 10; guard++) {
    cursor = addDay(cursor, -1);
    if (isTradingDay(cursor)) return cursor;
  }
  throw new Error(`No trading day found within ten days before ${day}.`);
}

/** The close `count` trading sessions after `day`; the exact horizon. */
export function addTradingDays(day, count) {
  let cursor = day;
  for (let i = 0; i < count; i++) cursor = nextTradingDay(cursor);
  return cursor;
}
