# Coding standards

Read during review, not implementation.

## Interface

- Protocol and ARIA are the contract: assert rendered text, roles, labels and state. Class names are implementation detail except where they carry the contract (e.g. an active filter's `aria-pressed`).
- Colour must be semantic: ember for critical and lag ≥ 7 days, cobalt for high tier and measured span, green/red for direction and drift, ash for ambient. A new colour needs a meaning.
- A view opens on data. A headline or explanatory paragraph needs to earn its line.
- Every table has a caption and scoped headers; every route survives 390 px with no horizontal overflow.
- Themes: day default, night persisted before paint. New components ship in both and meet 4.5:1 body contrast.

## Behaviour

- Route handlers stay thin; SQL lives in `repo.js`; scoring stays pure.
- Mutations are idempotent where the domain allows; no duplicate row on rerun.
- A missing price, bar or filing produces a recorded state, never an invented value.
- Errors are JSON with a code; 500s log without leaking stacks.

## Process

- `pnpm check` and `pnpm smoke` before commit; the hook enforces the former.
- UI changes start as a prototype on `prototype/<name>` and merge only after approval.
- Deleting a helper means deleting its CSS and call sites in the same commit.
- Multi-line edits go through the editor one hunk at a time; a regex replace is for a single line. A `-replace` that matches nothing fails silently, so re-read the target and say so before moving on.
- A new hook needs a caller test. A new refetch or replay path needs an idempotency test.
- A ticket's status and checkboxes move in the commit that lands the work.
- A pass that touches more than three modules, or writes an ADR, runs `/code-review` over the diff before merge. The author's own checks are not a review.
- An architecture candidate lands as a ticket with a stated scope; its card is not done until that scope closes. Name the remainder in a new ticket rather than in prose.
- A source ticket is not done until one run against the real host is recorded in the ticket under a `## Live run` heading: the command, then the probe line showing what answered. Green fixtures are not evidence that the host works, and review checks the heading exists.

## Unknowns

- An unknown input must surface in components or copy. A gate that silently skips on missing data is a defect.

## External data

- External shapes are fixtures: capture one real sample before trusting a parser, and keep a read-only probe (`members:probe`, `house:probe`).
- A stochastic input is fixtured from its real medium. A generated sample fixes shape only; a camera scan's skew, truncation and scale are the test, so the fixture is a real page.
- Test through the real seam. A hand-built parse object is evidence for the store and never for the parser.
- A threshold lands with its observed distribution in the spec **and in its ticket** (samples taken, observed range), and the probe prints the live ratio, so a wrong number shows on the first run.
- An ADR claim about behaviour carries a `Verified against:` line naming the test or command that shows it. Writing the decision before the code is fine; claiming it works is not.
- Encoding is checkable: no BOM, no double-encoded punctuation.




