import { FormEvent, useState } from "react";
import type { Plan } from "./calendar";
import { api, dateLabel, message } from "./journal";
export const priorities: Record<string, string> = {
  KEY: "Kluczowy",
  SUPPORT: "Uzupełniający",
  EASY: "Opcjonalny",
};
const explanation: Record<string, string> = {
  KEY: "Główny bodziec tygodnia, również przy niskiej intensywności.",
  SUPPORT: "Buduje objętość lub wspiera główny bodziec.",
  EASY: "Ma najniższy priorytet przy ograniczonym czasie.",
};
export type Bounds = { min: number; max: number; metric?: string };
export type Targets = {
  power?: Bounds;
  hr?: Bounds;
  rpe?: Bounds;
  cadence?: { min_rpm: number; max_rpm: number; mode: string; intent: string };
};
type Step = { type: string; duration_s: number; targets?: Targets };
export type Structure = {
  editor?: string;
  flexible_time?: boolean;
  type?: string;
  steps?: Step[];
  outcome?: string;
  environment?: string | null;
  reference?: unknown;
  weekly_plan_id?: string;
  adjustment_id?: string;
  heat?: {
    minutes: number;
    purpose: string;
    monitoring: string;
    safety: string;
    source_id: string;
  };
};
const labels: Record<string, string> = {
  power: "Moc · % FTP",
  hr: "Tętno · % progu",
  rpe: "RPE · 0–10",
  cadence: "Kadencja · obr./min",
};
const intents: Record<string, string> = {
  low_cadence: "Niska kadencja",
  high_cadence: "Wysoka kadencja",
  technique: "Technika",
  custom: "Własny zakres",
};
export function targetText(t: Targets = {}) {
  return [
    t.power && t.power.min + "–" + t.power.max + "% FTP",
    t.hr && t.hr.min + "–" + t.hr.max + "% progu HR",
    t.rpe && "RPE " + t.rpe.min + "–" + t.rpe.max,
    t.cadence?.mode === "range" &&
      t.cadence.min_rpm + "–" + t.cadence.max_rpm + " obr./min",
  ]
    .filter(Boolean)
    .join(" · ");
}
function range(form: FormData, key: string) {
  const a = form.get(key + "Min"),
    b = form.get(key + "Max");
  if (!a && !b) return;
  if (!a || !b || Number(a) > Number(b))
    throw Error(
      (labels[key] || "RPE pracy") +
        " — wpisz obie granice w kolejności od mniejszej do większej.",
    );
  return { min: Number(a), max: Number(b) };
}
const pad = (n: number) => String(n).padStart(2, "0");
const clock = (d: Date) => pad(d.getHours()) + ":" + pad(d.getMinutes());
function localISO(d: Date) {
  const offset = -d.getTimezoneOffset();
  return (
    new Date(+d + offset * 60000).toISOString().slice(0, 19) +
    (offset < 0 ? "-" : "+") +
    pad(Math.floor(Math.abs(offset) / 60)) +
    ":" +
    pad(Math.abs(offset) % 60)
  );
}
export function Editor({
  plan,
  day,
  days,
  athlete,
  busy,
  setBusy,
  save,
  sports,
}: {
  plan?: Plan;
  day: number;
  days: Date[];
  athlete: string;
  busy: boolean;
  setBusy: (b: boolean) => void;
  save: (p: Plan) => void;
  sports: string[];
}) {
  const structure = plan?.workout_structure,
    steps = structure?.steps || [];
  const work = steps.filter((s) => s.type === "work");
  const t = work[0]?.targets || plan?.targets || {};
  const [priority, setPriority] = useState(plan?.priority || "SUPPORT");
  const [intervals, setIntervals] = useState(!!work.length);
  const [error, setError] = useState("");
  const [block, setBlock] = useState({
    warm:
      steps.find((s) => s.type === "warmup")?.duration_s ??
      (work.length ? 0 : 900),
    count: work.length || 3,
    work: work[0]?.duration_s ?? (work.length ? 0 : 900),
    rest:
      steps.find((s) => s.type === "recovery")?.duration_s ??
      (work.length ? 0 : 300),
    cool:
      steps.find((s) => s.type === "cooldown")?.duration_s ??
      (work.length ? 0 : 1200),
  });
  const total =
    block.warm +
    block.count * block.work +
    (block.count - 1) * block.rest +
    block.cool;
  const times: Record<keyof typeof block, string> = {
    warm: "Rozgrzewka",
    count: "Powtórzenia",
    work: "Praca",
    rest: "Przerwa",
    cool: "Schłodzenie",
  };
  const disciplines: Record<string, string> = {
    cycling: "Kolarstwo",
    strength: "Siła",
    running: "Bieg",
    swimming: "Pływanie",
    mobility: "Mobilność",
  };
  const hasTime = plan && !structure?.flexible_time;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setError("");
    try {
      const name = String(f.get("name")).trim();
      if (!name) throw Error("Wpisz nazwę treningu.");
      const day = new Date(days[Number(f.get("day"))]);
      const time = String(f.get("time") || "");
      const [h, m] = (time || "12:00").split(":").map(Number);
      day.setHours(h, m);
      if (day.getHours() !== h)
        throw Error("Ta godzina nie istnieje w dniu zmiany czasu.");
      const power = range(f, "power"),
        hr = range(f, "hr"),
        rpm = range(f, "cadence"),
        rpe = range(f, "rpe"),
        workRpe = intervals ? range(f, "workRpe") : undefined;
      const target: Targets = {};
      if (power) target.power = { ...power, metric: "avg_power_pct_ftp" };
      if (hr) target.hr = { ...hr, metric: "avg_hr_pct_threshold" };
      if (rpm)
        target.cadence = {
          mode: "range",
          min_rpm: rpm.min,
          max_rpm: rpm.max,
          intent: String(f.get("intent")),
        };
      const targets: Targets = intervals ? {} : target;
      if (rpe) targets.rpe = rpe;
      const workout_structure: Structure = {
        editor: "coach-v3",
        type: intervals ? "intervals" : "steady",
        flexible_time: !time,
        outcome: structure?.outcome,
      };
      if (structure?.adjustment_id)
        workout_structure.adjustment_id = structure.adjustment_id;
      if (structure?.weekly_plan_id || structure?.adjustment_id) {
        workout_structure.weekly_plan_id = structure.weekly_plan_id;
        if (String(f.get("sport")) === plan?.sport) {
          workout_structure.environment = structure.environment;
          workout_structure.reference = structure.reference;
        }
      }
      if (intervals) {
        if (workRpe) target.rpe = workRpe;
        const steps: Step[] = [];
        if (block.warm) steps.push({ type: "warmup", duration_s: block.warm });
        for (let i = 0; i < block.count; i++) {
          if (i && block.rest)
            steps.push({ type: "recovery", duration_s: block.rest });
          steps.push({ type: "work", duration_s: block.work, targets: target });
        }
        if (block.cool)
          steps.push({ type: "cooldown", duration_s: block.cool });
        workout_structure.steps = steps;
      }
      let notes = String(f.get("notes")).trim();
      if (structure?.heat && f.get("keepHeat")) {
        const h = structure.heat;
        if (
          intervals ||
          String(f.get("sport")) !== "cycling" ||
          priority === "KEY" ||
          !rpe ||
          rpe.max > 4 ||
          rpm ||
          (power && power.max > 75) ||
          (hr && hr.max > 90) ||
          Number(f.get("minutes")) < h.minutes
        )
          throw Error(
            "HEAT wymaga spokojnej jazdy i zachowania bezpiecznej struktury. Zdejmij oznaczenie przy zmianie bodźca.",
          );
        workout_structure.heat = h;
      } else if (structure?.heat)
        notes = notes
          .split("\n")
          .filter((l) => !l.startsWith("HEAT ·"))
          .join("\n");
      const input = {
        name,
        sport: String(f.get("sport")),
        priority,
        planned_start_at: localISO(day),
        planned_duration_s: intervals ? total : Number(f.get("minutes")) * 60,
        notes: notes || null,
        targets,
        workout_structure,
      };
      setBusy(true);
      const result = athlete
        ? await api<Plan>(
            "calendar" + (plan ? "/" + plan.id : "") + "?athlete_id=" + athlete,
            plan ? "PUT" : "POST",
            input,
          )
        : { ...input, id: plan?.id || "draft" + Date.now() };
      save({ ...result, actual_id: null, actual_s: null, actual_start: null });
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="editor">
      <fieldset disabled={busy}>
        <h3>{plan ? "Edytuj trening" : "Zaplanuj trening"}</h3>
        <div className="planner">
          <label className="wide">
            Nazwa treningu
            <input
              name="name"
              required
              maxLength={200}
              defaultValue={plan?.name}
              placeholder="np. Tempo 3 × 15 min"
            />
          </label>
          <label>
            Dzień
            <select name="day" defaultValue={day}>
              {days.map((d, i) => (
                <option key={i} value={i}>
                  {dateLabel(d)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Sport
            <select name="sport" defaultValue={plan?.sport || "cycling"}>
              {[
                ...new Set([
                  ...Object.keys(disciplines),
                  ...sports,
                  plan?.sport,
                ]),
              ].map(
                (s) =>
                  s && (
                    <option key={s} value={s}>
                      {disciplines[s] || s}
                    </option>
                  ),
              )}
            </select>
          </label>
          <label>
            Priorytet
            <select
              name="priority"
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
            >
              {Object.entries(priorities).map(([v, n]) => (
                <option key={v} value={v}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p>{explanation[priority]}</p>
        <details open={!!hasTime}>
          <summary>Godzina rozpoczęcia · opcjonalnie</summary>
          <input
            aria-label="Godzina"
            name="time"
            type="time"
            defaultValue={hasTime ? clock(new Date(plan.planned_start_at)) : ""}
          />
        </details>
        <div className="pair">
          <label>
            Struktura
            <select
              value={intervals ? "intervals" : "steady"}
              onChange={(e) => setIntervals(e.target.value === "intervals")}
            >
              <option value="steady">Ciągły</option>
              <option value="intervals">Interwały</option>
            </select>
          </label>
          {intervals ? (
            <strong>Łącznie {total / 60} min</strong>
          ) : (
            <label>
              Czas w minutach
              <input
                type="number"
                min="1"
                name="minutes"
                required
                defaultValue={(plan?.planned_duration_s || 3600) / 60}
              />
            </label>
          )}
        </div>
        {intervals && (
          <>
            <div className="planner">
              {(Object.keys(times) as (keyof typeof times)[]).map((k) => (
                <label key={k}>
                  {times[k]}
                  {k === "count" ? "" : " · min"}
                  <input
                    type="number"
                    required
                    min={k === "count" || k === "work" ? 1 : 0}
                    max={k === "count" ? 100 : 1440}
                    defaultValue={k === "count" ? block[k] : block[k] / 60}
                    onChange={(e) =>
                      setBlock({
                        ...block,
                        [k]: Number(e.target.value) * (k === "count" ? 1 : 60),
                      })
                    }
                  />
                </label>
              ))}
            </div>
            <p>
              {block.count} × {block.work / 60} min pracy ·{" "}
              {Math.max(0, block.count - 1)} przerw po {block.rest / 60} min
            </p>
          </>
        )}
        <details open={!!targetText(t) || !!plan?.targets?.rpe}>
          <summary>Cele treningu · opcjonalnie</summary>
          <p>
            {intervals
              ? "Moc, tętno i kadencja dotyczą odcinków pracy. RPE sesji i RPE pracy mają osobne pola."
              : "Puste zakresy pozostają bez oceny. Domyślna kadencja jest dowolna."}
          </p>
          <div className="ranges">
            {Object.entries(labels).map(([k, label]) => {
              const bounds =
                k === "rpe"
                  ? plan?.targets?.rpe
                  : k === "cadence"
                    ? { min: t.cadence?.min_rpm, max: t.cadence?.max_rpm }
                    : k === "hr"
                      ? t.hr
                      : t.power;
              return (
                <div key={k}>
                  {label}
                  <div className="pair">
                    {["Min", "Max"].map((suffix, i) => (
                      <input
                        key={suffix}
                        type="number"
                        step={k === "rpe" ? 0.5 : "any"}
                        min={k === "cadence" ? 20 : k === "rpe" ? 0 : 1}
                        max={
                          k === "rpe" ? 10 : k === "cadence" ? 250 : undefined
                        }
                        name={k + suffix}
                        aria-label={label + " " + suffix}
                        placeholder={i ? "do" : "od"}
                        defaultValue={i ? bounds?.max : bounds?.min}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          {intervals && (
            <div>
              RPE odcinków pracy · 0–10
              <div className="pair">
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="10"
                  name="workRpeMin"
                  aria-label="RPE pracy od"
                  placeholder="od"
                  defaultValue={work[0]?.targets?.rpe?.min}
                />
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="10"
                  name="workRpeMax"
                  aria-label="RPE pracy do"
                  placeholder="do"
                  defaultValue={work[0]?.targets?.rpe?.max}
                />
              </div>
            </div>
          )}
          <label>
            Cel zadanej kadencji
            <select name="intent" defaultValue={t.cadence?.intent || "custom"}>
              {Object.entries(intents).map(([v, n]) => (
                <option key={v} value={v}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </details>
        {structure?.heat && (
          <label className="consent">
            <input type="checkbox" name="keepHeat" defaultChecked /> Zachowaj
            HEAT · {structure.heat.minutes} min w ramach jednostki
          </label>
        )}
        <label>
          Założenia
          <textarea
            rows={4}
            name="notes"
            defaultValue={plan?.notes || ""}
            maxLength={5000}
            placeholder="Co jest najważniejsze w tej jednostce?"
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button className="primary">
          {busy
            ? "Zapisuję…"
            : plan
              ? "Zapisz zmiany"
              : athlete
                ? "Zapisz w planie"
                : "Dodaj w demo"}
        </button>
      </fieldset>
    </form>
  );
}
