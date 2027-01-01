"""Conservative, deterministic cycling analysis of explicitly timestamped streams."""
from math import isfinite, sqrt

VERSION = "cycling-stream-v1"
MAX_SECONDS = 7 * 86400
CHANNELS = {"watts": (0, 3000), "heartrate": (1, 260), "cadence": (0, 250)}
MIN_COVERAGE = .90


def number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and isfinite(v)


def normalize(payload, elapsed=None):
    """One elapsed second per slot; never interpolate, compress gaps or invent time."""
    if not isinstance(payload, list):
        raise ValueError("invalid_streams")
    streams = {}
    for item in payload:
        if isinstance(item, dict) and item.get("type") in ("time", *CHANNELS):
            key = item["type"]
            if key in streams:
                raise ValueError("duplicate_channel")
            streams[key] = item.get("data")
    times = streams.get("time")
    if not isinstance(times, list) or not times or len(times) > MAX_SECONDS:
        raise ValueError("missing_time")
    previous = -1
    for t in times:
        if not number(t) or int(t) != t or not previous < t < MAX_SECONDS:
            raise ValueError("invalid_time")
        previous = t
    length = int(times[-1]) + 1
    if number(elapsed) and elapsed > 0:
        if elapsed > MAX_SECONDS or abs(length - elapsed) > max(5, elapsed * .02):
            raise ValueError("incomplete_timeline")
        length = max(length, int(elapsed))
    result = {}
    for key, (lo, hi) in CHANNELS.items():
        data = streams.get(key)
        if not isinstance(data, list) or len(data) != len(times):
            continue
        out = [None] * length
        for t, v in zip(times, data):
            if number(v) and lo <= v <= hi:
                out[int(t)] = float(v)
        if any(v is not None for v in out):
            result[key] = out
    if not result:
        raise ValueError("missing_channels")
    return result, length


def round2(v):
    return round(v, 2)


def stats(values, start, end, bounds=None):
    valid = [v for v in values[start:end] if v is not None]
    coverage = len(valid) / (end - start)
    mean = sum(valid) / len(valid) if valid else None
    enough = coverage >= MIN_COVERAGE
    result = dict(coverage=round(coverage, 3), average=round2(mean) if enough else None)
    if bounds:
        result["target"] = [round2(x) for x in bounds]
        if enough:
            result["within_range"] = round(sum(bounds[0] <= v <= bounds[1] for v in valid) / len(valid), 3)
            result["average_in_range"] = bounds[0] <= mean <= bounds[1]
    return result


def target_bounds(kind, target, performance, structure, selected):
    if not isinstance(target, dict) or not selected:
        return None
    if kind == "cadence":
        if target.get("mode") != "range":
            return None
        lo, hi = target.get("min_rpm"), target.get("max_rpm")
        factor = 1
    else:
        env = performance.get("environment")
        if not env or structure.get("environment") not in (env, None):
            return None
        reference = structure.get("reference")
        metric = "avg_power_pct_ftp" if kind == "watts" else "avg_hr_pct_threshold"
        threshold = performance.get("ftp_w" if kind == "watts" else "threshold_hr_bpm")
        if target.get("metric") != metric or not number(threshold) or threshold <= 0:
            return None
        if isinstance(reference, dict):
            ref = reference.get("ftp_w" if kind == "watts" else "hr")
            if ref != threshold:
                return None
        lo, hi = target.get("min"), target.get("max")
        factor = threshold / 100
    if number(lo) and number(hi) and 0 <= lo <= hi and hi > 0:
        return lo * factor, hi * factor
    return None


def interval_report(streams, length, structure, performance, selected, offset):
    steps = structure.get("steps")
    if not isinstance(steps, list) or not steps or len(steps) > 250:
        return dict(status="no_supported_steps", repetitions=[])
    if not all(isinstance(s, dict) and s.get("type") in ("work", "warmup", "recovery", "cooldown")
               and number(s.get("duration_s")) and 0 < s["duration_s"] <= MAX_SECONDS
               and int(s["duration_s"]) == s["duration_s"] for s in steps):
        return dict(status="no_supported_steps", repetitions=[])
    start = offset if offset is not None else 0
    if start >= length or start + sum(s["duration_s"] for s in steps) > MAX_SECONDS:
        return dict(status="alignment_outside_recording", repetitions=[])
    reps = []
    for step in steps:
        end = start + int(step["duration_s"])
        if step["type"] == "work":
            targets = step.get("targets")
            targets = targets if isinstance(targets, dict) else {}
            metrics = {}
            for channel, key in (("watts", "power"), ("heartrate", "hr"), ("cadence", "cadence")):
                if channel not in streams:
                    continue
                # HR response lags; short repetitions are descriptive only.
                bounds = target_bounds(channel, targets.get(key), performance, structure,
                                       selected.get(channel)) if channel != "heartrate" or end - start >= 300 else None
                metrics[channel] = stats(streams[channel], start, end, bounds)
            reps.append(dict(number=len(reps) + 1, start_s=start, end_s=end, metrics=metrics))
        start = end
    return dict(status="confirmed_schedule" if offset is not None else "provisional_schedule",
                offset_s=offset, repetitions=reps)


def decoupling(streams, length, structure):
    if not {"watts", "heartrate"} <= streams.keys():
        return dict(status="missing_paired_data")
    if length < 3600:
        return dict(status="too_short")
    if structure.get("heat"):
        return dict(status="heat_context")
    if structure.get("type") == "intervals" or structure.get("steps"):
        return dict(status="interval_context")
    # Omit first/last 10 minutes. Compare equal halves of the remaining timeline.
    start, end = 600, length - 600
    mid = start + (end - start) // 2
    end = mid + (mid - start)
    halves = []
    for a, b in ((start, mid), (mid, end)):
        pairs = [(p, h) for p, h in zip(streams["watts"][a:b], streams["heartrate"][a:b])
                 if p is not None and h is not None]
        coverage = len(pairs) / (b - a)
        if coverage < MIN_COVERAGE:
            return dict(status="insufficient_coverage")
        power = sum(p for p, _ in pairs) / len(pairs)
        hr = sum(h for _, h in pairs) / len(pairs)
        if power < 1:
            return dict(status="variable_power")
        cv = sqrt(sum((p - power)**2 for p, _ in pairs) / len(pairs)) / power
        coasting = sum(p == 0 for p, _ in pairs) / len(pairs)
        if cv > .20 or coasting > .05:
            return dict(status="variable_power")
        halves.append(dict(power_w=round2(power), hr_bpm=round2(hr), ef=power/hr,
                           coverage=round(coverage, 3), start_s=a, end_s=b))
    a, b = halves
    if abs(b["power_w"] / a["power_w"] - 1) > .10:
        return dict(status="variable_power")
    change = (a["ef"] - b["ef"]) / a["ef"] * 100
    for half in halves:
        half["ef"] = round(half["ef"], 4)
    return dict(status="steady_estimate", drift_pct=round2(change), halves=halves)


def durability(streams, length):
    power = streams.get("watts")
    if not power:
        return dict(status="missing_power", windows=[])
    if length < 5400:
        return dict(status="too_short", windows=[])
    # Prefix sums retain elapsed time; measured work is a lower bound with gaps.
    sums, counts = [0.0], [0]
    for v in power:
        sums.append(sums[-1] + (v if v is not None else 0))
        counts.append(counts[-1] + (v is not None))
    third = length // 3
    windows = []
    for seconds in (300, 1200):
        best = []
        for a, b in ((0, third), (length-third, length)):
            peak = None
            for i in range(a, b-seconds+1):
                # Full observed coverage for peak powers. Missing data are not zeros.
                if counts[i+seconds]-counts[i] != seconds:
                    continue
                mean = (sums[i+seconds]-sums[i])/seconds
                if peak is None or mean > peak[0]:
                    peak = (mean, i)
            best.append(peak)
        early, late = best
        if early and late and early[0] >= 1:
            i = late[1]
            windows.append(dict(seconds=seconds, early_w=round2(early[0]), late_w=round2(late[0]),
                                late_early_pct=round2(late[0]/early[0]*100),
                                early_start_s=early[1], late_start_s=i,
                                measured_work_before_late_kj=round2(sums[i]/1000),
                                work_coverage=round(counts[i]/i, 3) if i else None))
    return dict(status="observed_peaks" if windows else "insufficient_coverage",
                windows=windows, measured_work_kj=round2(sums[-1]/1000),
                work_coverage=round(counts[-1]/length, 3))


def analyze(streams, length, structure, performance, selected, offset=None):
    return dict(method=VERSION, status="available", duration_s=length,
                channels={k: stats(v, 0, length) for k, v in streams.items()},
                interval=interval_report(streams, length, structure, performance, selected, offset),
                decoupling=decoupling(streams, length, structure),
                durability=durability(streams, length))
