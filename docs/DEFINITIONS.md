# Definitions

The rules this demo computes, in plain words. They are ported from the Undrd
Control product and cited by name only. All code here is written fresh in
TypeScript, over synthetic data. Each rule lists the simplifications the demo
makes.

## Shift calendar (Undrd #359 shift calendar)

- A plant has a timezone and weekly shift patterns: name, weekdays, start and
  end (an end earlier than the start crosses midnight) and breaks.
- Each (shift, local date) is an **occurrence**, keyed `"Name|YYYY-MM-DD"` by the
  date it starts on.
- **Planned windows** are an occurrence's span with its breaks removed. A plant
  with no pattern would be 24x7 and one with no timezone UTC; the demo has both.
- Periods resolve in the plant's zone: `today` starts at local midnight,
  `last_7_days` is the six local days before today plus today, `previous_shift`
  is the latest occurrence that has ended, `current_shift` the one containing now
  (an error when none). Everything is cut at the clock.
- Wall-clock times follow the zone's clock changes (a Night shift over a spring
  change is 7 elapsed hours).

Simplifications: one pattern for the whole plant, no calendar exceptions, no
per-machine shifts. A range that starts before the data is clipped and flagged
`pre_event_stream`.

## Spans: runs, stops, small stops, no data (Undrd ADR-0035 OEE definitions)

- Planned time is the windows, plus any running time outside them
  (`unscheduled_run_s`, also counted as run time).
- A **run** is a maximal sequence of consecutive `stopped`, `alarm` or `other`
  intervals; `no_data` breaks continuity. A run is judged whole, wherever the
  period cuts it.
- A run whose planned overlap is at least `min_stop_s` (300 s here) is a
  **stop**. Its identity is the id of its first interval. A shorter run is a
  **small stop**: it stays inside run time and is a performance loss.
- A stop is **open** when it reaches the clock.
- `no_data` is never a stop and never a small stop; planned `no_data` is an
  availability loss. A span is counted once, where its planned time first begins.
- A stop classified with a `not_scheduled` reason leaves planned time and is
  counted as `excluded_s`.

Simplifications: no `disconnected` state, no occurrences cut by exceptions, no
"first machine event" trimming (the demo's data starts at the period's start).

## OEE (Undrd ADR-0035 OEE definitions)

- Availability A = run / planned.
- Performance P = sum(ideal cycle x parts) / run time of programs that have an
  ideal cycle. Coverage = rated run / run. No coverage means no P and the flag
  `ideal_cycle_missing`; partial coverage the flag `partial_ideal_coverage`.
- P above 1 is reported as computed (`performance_over_100`); OEE uses min(P, 1).
- Quality Q: with no inspection camera linked it is assumed to be 1 and flagged
  `quality_assumed`.
- OEE = A x min(P, 1) x Q; fully productive time = OEE x planned.
- A machine that never ran has OEE 0.
- The plant aggregates only machines with an OEE: A = sum(run) / sum(planned),
  P = sum(P' x run) / sum(run), Q = sum(FPT) / sum(P' x run),
  OEE = sum(FPT) / sum(planned), so A x P x Q = OEE exactly.
- Parts belong to the running interval's program and to the shift whose window
  contains the interval.
- The ideal cycle of a program is manual, else learned.

Simplifications: quality is always assumed (no cameras); ideals are fixed values
(nothing is learned); no daily cache.

## Downtime reasons and the six big losses (Undrd #362 downtime reasons)

- A stop is classified by a person with a leaf of the reason tree. The tree has
  11 entries; categories are `unplanned_stop`, `planned_stop`, `not_scheduled`.
- A stop nobody explained is **unclassified**: its own bucket, never folded
  into another.
- Per machine, in seconds inside planned time: availability losses are stops by
  category, unclassified and no data. Of the run time of programs with an ideal,
  what the parts earned (capped at that run time) is productive; the rest is
  `small_stops_s` (small stops inside rated programs, as far as the rest reaches)
  and `slow_cycles_s`. Run time of programs without an ideal is `unrated_run_s`.
  `rejects_s` = (1 - Q) x earned. The buckets plus fully productive time add up to
  planned time.
- The Pareto rolls sub-reasons up to their parent and adds the virtual
  `unclassified` and `no_data` bars.
- A session may classify a stop; that changes only that session's view.

Simplifications: English labels only; no per-organisation tree.

## Parts to limit (Undrd #717 parts to limit)

- A probe reading gives the true wear at that moment: wear before minus the
  error divided by the divisor. Its sign is read once per axis from the median
  of the events, so an outside diameter (wearing towards negative) reads positive.
- One event per reading in the demo; the x axis is parts, each event counting
  the parts between probes.
- A Theil-Sen line (median of pairwise slopes) is fitted through the newest 50
  events, the first two dropped from 7 events up. Under 5 events the state is
  `learning`; a slope that is not positive is `flat`; otherwise `tracking`.
- Remaining wear D = limit - max(fitted wear now, |register|).
  probes_left = ceil(D / (rate x N)); the parts are
  [probes_left x N - (N - 1), probes_left x N].
- A part-count life caps the figure and names itself (`eol_binding` `parts`)
  when it is the shorter.
- `swap_soon` only when the wear binds and at most 50 parts, or one probe, are
  left.

Simplifications: one row is one event; one axis; no Z register; no stop-band or
macro rows; no forecast bands.

## Tool life state (Undrd #423 tool life, #419 wear bands)

- Life ratio = the larger of worst register / wear limit and parts since change
  / part-count life. `expired` at 1, `prewarn` at the tool's prewarn share
  (0.8), else `ok`.
- A reading is `ok`, `warn` (error beyond half the side tolerance) or `fail`
  (beyond the tolerance); `stopped` is a reading that stopped the machine.

Simplifications: the demo's `warn` band starts at 0.010 against a 0.020
tolerance and never stops a machine.

## Acceleration (demo only)

A simplification of the product's wear forecast: the Theil-Sen slope of the last
25 events against that of the earlier ones (a window capped at 100 events). It
needs 42 events, and flags `accelerating` only when the ratio is 1.5 or more and
the tool is at least half way through its wear limit.

## Which tools are "due"

A tool is due when its life state is `prewarn` or `expired`, `swap_soon` is set,
it is accelerating, or its time to limit is 8 running hours or less. Time to
limit = parts left x the machine's run seconds per part over the last 7 days;
the date is found by walking forward through planned time.

## Alerts (Undrd fleet alert source keys)

- `{device}/tool_life/{tool}`: warn at prewarn, crit at expired.
- `{device}/oot/{program}/{ordinal}`: warn for a reading in band `fail` or
  `stopped` in the last 30 minutes.
- `{device}/unclassified_stop`: warn for an open stop with 30 minutes or more
  of planned time and no reason.
