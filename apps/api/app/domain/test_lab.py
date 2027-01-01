"""Versioned test calculations. A test is not a physiological diagnosis."""
from math import isfinite

FTP = "ftp20-v1"
UDT = "udt26-v1"
VERSION = "test-lab-v1"
TARGET_KJ_KG = 26.0
# Product comparison tolerances, not validated universal training prescriptions.
WORK_TOLERANCE = .05
FTP_REVIEW_DAYS = 42
UDT_REVIEW_DAYS = 56


def window(power, start, end):
    if not 0 <= start < end <= len(power):
        raise ValueError("Test window outside recorded timeline")
    values = power[start:end]
    if any(v is None or not isfinite(v) for v in values):
        raise ValueError("Missing power samples in test window; no interpolation")
    return sum(values)


def from_stream(power, protocol, obs):
    t = obs.twenty_start_s
    p20 = window(power, t, t + 1200)/1200
    values = {"power20_w": p20, "coverage": 1.0,
              "twenty_start_s": t}
    if protocol == UDT:
        start, five = obs.preload_start_s, obs.five_start_s
        values.update(power5_w=window(power, five, five+300)/300,
                      preload_kj=window(power, start, five)/1000,
                      preload_s=five-start, recovery_s=t-five-300,
                      work_before20_kj=window(power, start, t)/1000,
                      preload_start_s=start, five_start_s=five)
    if p20 < 1 or (protocol == UDT and (values["power5_w"] < 1 or values["preload_kj"] <= 0)):
        raise ValueError("Test windows do not contain positive work")
    return values


def evaluate(protocol, values, mass, completed, comparable, heat, mode):
    """Manual and stream observations are distinct; user attests protocol completion."""
    p20 = values["power20_w"]
    result = {"power20_w": round(p20, 2), "body_mass_kg": mass,
              "power20_wkg": round(p20/mass, 3) if mass else None,
              "protocol_completed": completed, "comparable_conditions": comparable,
              "heat": heat, "mode": mode, "eligible": False, "estimated_ftp_w": None}
    reasons = []
    if not completed:
        reasons.append("protocol_unconfirmed")
    if not comparable:
        reasons.append("conditions_unconfirmed")
    if heat:
        reasons.append("heat_context")
    if protocol == FTP:
        if not reasons:
            # 95% of maximal 20-min average is a field estimate, not MLSS or CP.
            result["estimated_ftp_w"] = round(p20 * .95, 1)
    else:
        p5, work, seconds, recovery = (values[k] for k in ("power5_w", "preload_kj", "preload_s", "recovery_s"))
        relative = work/mass
        before20 = values.get("work_before20_kj")
        if before20 is not None and before20 + .1 < work + p5*300/1000:
            raise ValueError("Work before 20-minute effort cannot be below preload plus 5-minute work")
        if work * 1000 / seconds > 3000:
            raise ValueError("Preload work inconsistent with duration")
        if abs(relative/TARGET_KJ_KG-1) > WORK_TOLERANCE + 1e-12:
            reasons.append("preload_outside_tolerance")
        result.update(power5_w=round(p5, 2), power5_wkg=round(p5/mass, 3),
                      preload_kj=round(work, 2), preload_kj_kg=round(relative, 3),
                      target_preload_kj=round(mass*TARGET_KJ_KG, 1),
                      preload_s=seconds, preload_avg_w=round(work*1000/seconds, 1),
                      recovery_s=recovery, work_before20_kj=round(before20, 2) if before20 is not None else None)
    result["eligible"] = not reasons
    result["reasons"] = reasons
    return result


def compare(new, old):
    """Compare direct paired observations, never one meter/environment to another."""
    keys = ("protocol", "device_id", "environment", "discipline", "setup_id", "mode")
    if any(new.get(k) != old.get(k) for k in keys):
        return None
    if not (new.get("eligible") and old.get("eligible")):
        return None
    if new["protocol"] == UDT:
        if (abs(new["preload_kj_kg"]/old["preload_kj_kg"]-1) > WORK_TOLERANCE
                or abs(new["preload_s"]/old["preload_s"]-1) > .10
                or abs(new["recovery_s"]-old["recovery_s"]) > 60):
            return None
    result = {"previous_day": old["day"], "previous_test_id": old["test_id"],
              "setup_known": bool(new.get("setup_id")), "conditional": True,
              "power20_delta_w": round(new["power20_w"]-old["power20_w"], 2),
              "power20_delta_pct": round((new["power20_w"]/old["power20_w"]-1)*100, 2)}
    if new["protocol"] == UDT:
        result.update(power5_delta_w=round(new["power5_w"]-old["power5_w"], 2),
                      power5_delta_pct=round((new["power5_w"]/old["power5_w"]-1)*100, 2))
    if new.get("power20_wkg") is not None and old.get("power20_wkg") is not None:
        result["power20_delta_wkg"] = round(new["power20_wkg"]-old["power20_wkg"], 3)
    return result
