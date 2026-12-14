# ADR 0016 — one futures write seam

Status: accepted (2026-12-14)

## Context

The three futures sources each grew their own write tail: the inbox literal, the reject-and-throw, the
signal rows, the counts. The copies had already drifted — `comex-notices` read a variable before its
declaration, so every rejected report threw a `ReferenceError` instead of recording the rejection, and
no test covered it.

## Decision

`src/futures-write.js` owns the shape: `rejectFuturesDocument`, `writeFuturesDocument`,
`writeEmptyFuturesDocument`, `writeFuturesNote`. A source hands it facts (`kind`, `ratio`, `detail`) and
the module builds the rows, with the kind's own label as the default title. The arithmetic stays in
`physicals.js` and `cohort-signals.js` (ADR-0012, ADR-0013).

## Considered options

- **Let each source keep its tail.** Provenance copy differs slightly per source, so it looked justified;
  the ReferenceError shows the cost is drift, not authorship.
- **Put the facts in the seam too.** That would drag percentile and threshold logic into a module that
  has no business knowing them.

## Consequences

A new kind needs a label and a detail line, not a new copy branch. A source that wants a different
title still passes one. The reject path exists once, and the test suite exercises it once.
