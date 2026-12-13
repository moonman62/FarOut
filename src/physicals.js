// The futures lens's arithmetic, I/O-free. Every leg is a ratio against its own configured threshold,
// because a threshold that holds in a thin market has to hold in a fat one. The unit of each ratio is
// the threshold itself, so the tier model reads `1` as "exactly at the line".
//
// Registered cover and queue building need open interest, which the COMEX reports do not carry. A
// missing paper interest is `unavailable`, never a zero cover — a zero would read as maximum scarcity.

import { DAY_MS, daysBetween } from "./dates.js";
import {
  FUTURES_CANCEL_SHARE, FUTURES_COVER_LOW_DAYS, FUTURES_DELIVERY_WINDOW_DAYS, FUTURES_QUEUE_BUILD_SHARE,
  FUTURES_REGISTERED_DRAIN_RATIO, FUTURES_REGISTERED_DRAIN_SESSIONS, FUTURES_UNSTOPPED_SHARE
} from "./config.js";

/** Days of paper interest the registered stock covers, or `unavailable` when paper interest is unknown. */
export function registeredCover(registered, openInterest) {
  const paper = Number(openInterest);
  if (!Number.isFinite(paper) || paper <= 0) return { days: null, state: "unavailable" };
  return { days: Number(registered) / paper, state: "reported" };
}

/** The registered leg: scarcity fires under the cover floor, and the multiple is the strength unit. */
export function coverSignal({ registered, openInterest }) {
  const cover = registeredCover(registered, openInterest);
  if (cover.state !== "reported") return null;
  if (!(cover.days < FUTURES_COVER_LOW_DAYS)) return null;
  return { kind: "registered_cover_low", ratio: FUTURES_COVER_LOW_DAYS / cover.days, cover };
}

/**
 * The drain leg: registered stock down by the threshold share against the session ten back. A missing
 * comparison row emits nothing rather than comparing with yesterday.
 */
export function drainSignal(registered, prior) {
  if (!prior || !(Number(prior.registered) > 0)) return null;
  const change = (Number(prior.registered) - Number(registered)) / Number(prior.registered);
  if (!(change >= FUTURES_REGISTERED_DRAIN_RATIO)) return null;
  return { kind: "registered_cover_low", ratio: change / FUTURES_REGISTERED_DRAIN_RATIO, change };
}

/** Withdrawals as a share of registered stock: metal already leaving the stack. */
export function withdrawalSignal({ registered, withdrawn }) {
  const stock = Number(registered);
  if (!(stock > 0)) return null;
  const share = Number(withdrawn) / stock;
  if (!(share > FUTURES_CANCEL_SHARE)) return null;
  return { kind: "registered_withdrawal_surge", ratio: share / FUTURES_CANCEL_SHARE, share };
}

/** Unmatched notices as a share of the day's notices: shorts still hunting metal. */
export function unstoppedSignal({ notices, stopped }) {
  const issued = Number(notices);
  if (!(issued > 0)) return null;
  const unmatched = issued - Number(stopped);
  const share = unmatched / issued;
  if (!(share > FUTURES_UNSTOPPED_SHARE)) return null;
  return { kind: "notice_unstopped", ratio: share / FUTURES_UNSTOPPED_SHARE, share, unmatched };
}

/** Day-one notices as a share of paper interest: a queue being built. */
export function queueBuildSignal({ notices, openInterest }) {
  const paper = Number(openInterest);
  if (!Number.isFinite(paper) || paper <= 0) return null;
  const share = Number(notices) / paper;
  if (!(share > FUTURES_QUEUE_BUILD_SHARE)) return null;
  return { kind: "notice_queue_build", ratio: share / FUTURES_QUEUE_BUILD_SHARE, share };
}

/** Whether a notice-day signal may fire: inside the window before the contract's first notice day. */
export function insideDeliveryWindow(day, firstNoticeDay) {
  if (!firstNoticeDay || !day) return false;
  const remaining = daysBetween(day, firstNoticeDay);
  return Number.isFinite(remaining) && remaining >= 0 && remaining <= FUTURES_DELIVERY_WINDOW_DAYS;
}

export { FUTURES_REGISTERED_DRAIN_SESSIONS };
