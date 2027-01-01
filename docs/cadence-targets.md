# Cadence targets

Cadence is not a default training compliance metric.

For ordinary cycling sessions, absence of a cadence target means cadence is
self-selected by the athlete.

Recorded cadence remains telemetry only and must not:
- reduce compliance,
- create a training deviation,
- influence Coach Decision.

An explicit cadence target is used only when cadence itself is part of the
training stimulus.

Supported cadence modes:
- self_selected
- range

Supported cadence intents for range targets:
- low_cadence
- high_cadence
- technique
- custom

Example range target:

    {
      "cadence": {
        "mode": "range",
        "min_rpm": 55,
        "max_rpm": 65,
        "intent": "low_cadence"
      }
    }

The intent is explicit and must not be inferred from universal RPM thresholds.

For structured workouts, cadence targets should normally be attached to the
specific workout step that carries the intended cadence stimulus.

Future interval analysis must assess cadence from the matching time-series
segment.

Whole-session average cadence must not be used to judge cadence-specific
intervals.

## Segment analysis

POST /v1/cadence/analyze with a session-relative 1 Hz series and the
target for one already matched step. The end second is exclusive.

    {
      "start_s": 1,
      "end_s": 5,
      "cadence_rpm": [90, 55, 65, null, 0, 90],
      "target": {"mode": "range", "min_rpm": 55, "max_rpm": 65, "intent": "low_cadence"}
    }

Here 3 of 4 seconds have readings (coverage_ratio 0.75). Two are in
range (in_range_ratio 2/3). Zero counts as recorded coasting. Send null
for gaps, including known dropouts. Missing trailing samples are unknown.
A range returns complete, partial or no_data according to coverage.
No readings, an omitted target or self_selected leave both in_range
fields null. Free cadence always returns not_applicable.
This endpoint neither stores results nor changes coaching decisions.
