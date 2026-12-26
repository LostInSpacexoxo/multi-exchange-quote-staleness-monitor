# Quote staleness monitor v0.1.0

## Goal
Deliver a Node 20+ TypeScript ESM library and CLI to compare public L2 books and recent trades through the ten specified Siebly SDKs.

## Decisions
- Use venue-native symbols, expose actual markets, and default to spot where available. Derive bid and ask from the same L2 snapshot. Isolate timeouts and invalid data per venue.
- Compute ages against a wall-clock anchor advanced by monotonic elapsed time. Track repeated top levels across successful polls with evidence of peer movement. Compare mids with the sample median.
- Emit snapshots, per-venue NDJSON events, CSV and tables. Keep guard-plan a planner only. Require a stale observation, cap aggregate USD at 100 and actions at three, and gate live mode on explicit intent and environment credentials. Leave attribution entirely to the SDKs.

## Acceptance criteria
Offline help and exchange listing work. All ten SDKs supply keyless reads. Age, freeze, spread and divergence flags explain each status. Errors expose no SDK payloads. Plans never submit trades. The installable MIT package contains a working CLI, exports, types and usage documentation.

## Test plan
Cover math and watch state, CLI validation, formats and caps, mocked public reads and signed SDK requests including attribution. Run strict type checks, lint, offline tests, build, disabled live gate and isolated package smoke tests. Provide opt-in live public tests but do not contact production during development.

## Planner and output details
- Guard-plan watches the target against peers. A stale target can produce one bounded cancel recommendation and an optional hedge on an explicitly selected healthy venue and side. Live planning checks environment variables and reconfirms staleness before emitting actions. No private requests or execution.
- Aged books are stale even if trades continue. Old trades on a fresh book are degraded. Exclude crossed/locked books and failures from the median. NDJSON includes healthy observations so consumers can detect recoveries.
