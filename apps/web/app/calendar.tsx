import { Editor, priorities, Targets, Structure, targetText } from "./editor";
import { useState } from "react";
import {
  api,
  Session,
  dateLabel,
  shift,
  duration,
  sport,
  message,
  demo,
} from "./journal";

export type Plan = {
  id: string;
  planned_start_at: string;
  name: string;
  priority: string;
  sport: string;
  planned_duration_s: number | null;
  notes: string | null;
  targets?: Targets;
  workout_structure?: Structure;
  status?: string;
  intervals_event_id?: string;
  training_setup_id?: string;
  actual_id: string | null;
  match_ambiguous?: boolean;
  actual_s: number | null;
  actual_start: string | null;
};
export type CalendarData = {
  sports?: string[];
  plans: Plan[];
  sessions: (Session & {
    plan_id?: string | null;
    match_ambiguous?: boolean;
  })[];
};
const time = (d: string) =>
  new Date(d).toLocaleTimeString("pl-PL", {
    hour: "2-digit",
    minute: "2-digit",
  });
const sameDay = (iso: string, day: Date) =>
  new Date(iso).toDateString() === day.toDateString();
export function sampleCalendar(start: Date): CalendarData {
  const sessions = demo(start);
  const plans = sessions.map((s, i) => ({
    id: "p" + i,
    planned_start_at:
      i === 1 ? shift(new Date(s.start_at), -1).toISOString() : s.start_at,
    name: i === 1 ? "Siła B" : s.sources[0].name,
    priority: ["KEY", "SUPPORT", "KEY", "EASY"][i],
    sport: i === 1 ? "strength" : "cycling",
    planned_duration_s: [120, 45, 75, 60][i] * 60,
    notes: i === 2 ? "3 × 12 min w tempie, przerwy 5 min." : null,
    targets:
      i === 2 ? { rpe: { min: 4, max: 6 } } : { rpe: { min: 2, max: 3 } },
    workout_structure:
      i === 2
        ? {
            type: "intervals",
            flexible_time: true,
            steps: [
              { type: "warmup", duration_s: 900 },
              ...Array.from({ length: 3 }, (_, i) => [
                ...(i ? [{ type: "recovery", duration_s: 300 }] : []),
                {
                  type: "work",
                  duration_s: 720,
                  targets: { power: { min: 80, max: 85 } },
                },
              ]).flat(),
              { type: "cooldown", duration_s: 840 },
            ],
          }
        : { flexible_time: true, editor: "coach-v3" },
    actual_id: i === 1 || new Date(s.start_at) > new Date() ? null : s.id,
    actual_s:
      i === 1 || new Date(s.start_at) > new Date() ? null : s.duration_s,
    actual_start:
      i === 1 || new Date(s.start_at) > new Date() ? null : s.start_at,
  }));
  return {
    plans,
    sessions: sessions
      .map((s, i) => ({
        ...s,
        plan_id: i === 1 ? null : plans[i].id,
      }))
      .filter((s) => new Date(s.start_at) <= new Date()),
  };
}

type Props = CalendarData & {
  start: Date;
  athlete: string;
  onSave: (p: Plan, remove?: boolean) => void;
  onSelect: (id: string) => void;
};
export default function Calendar({
  plans,
  sessions,
  sports,
  start,
  athlete,
  onSave,
  onSelect,
}: Props) {
  const days = Array.from({ length: 7 }, (_, i) => shift(start, i));
  const [day, setDay] = useState<number | null>(null),
    [busy, setBusy] = useState(false),
    [note, setNote] = useState("");
  const matched = plans.filter((p) => p.actual_id && !p.match_ambiguous);
  const ambiguous = plans.filter((p) => p.match_ambiguous).length;
  const total = plans.reduce((a, p) => a + (p.planned_duration_s ?? 0), 0);
  const unknown = plans.some((p) => p.planned_duration_s == null);
  const extras = sessions.filter((s) => !s.plan_id && !s.match_ambiguous);
  const [edit, setEdit] = useState<Plan>();
  function open(i: number | null, p?: Plan) {
    setDay(i);
    setEdit(p);
    setNote("");
    if (p)
      document
        .querySelector(".calendar")
        ?.scrollIntoView({ behavior: "smooth" });
  }
  async function change(p: Plan, outcome?: string) {
    if (!outcome && !window.confirm("Usunąć z planu „" + p.name + "”?")) return;
    setBusy(true);
    try {
      if (athlete)
        await api(
          "calendar/" +
            p.id +
            "?athlete_id=" +
            athlete +
            (outcome ? "&outcome=" + outcome : ""),
          outcome ? "PATCH" : "DELETE",
        );
      onSave(
        { ...p, workout_structure: { ...p.workout_structure, outcome } },
        !outcome,
      );
      open(null);
    } catch (e) {
      setNote(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="calendar">
      <div className="calhead">
        <div>
          <small>Kalendarz</small>
          <h2>Plan i wykonanie</h2>
        </div>
        <button
          className="primary"
          disabled={busy}
          onClick={() =>
            open(
              day === null
                ? Math.max(
                    0,
                    days.findIndex(
                      (d) => d.toDateString() === new Date().toDateString(),
                    ),
                  )
                : null,
            )
          }
        >
          {day === null ? "+ Dodaj trening" : "Zamknij formularz"}
        </button>
      </div>
      <p>
        Plan:{" "}
        <b>
          {plans.length
            ? unknown
              ? "niepełne dane"
              : duration(total)
            : "brak"}
        </b>{" "}
        · Dopasowane:{" "}
        <b>
          {matched.length} z {plans.length}
        </b>{" "}
        · Wykonane bez dopasowania: <b>{extras.length}</b>
        {ambiguous > 0 && (
          <>
            {" "}
            · Niejednoznaczne wpisy: <b>{ambiguous}</b>
          </>
        )}
      </p>
      {day !== null && (
        <Editor
          key={(edit?.id || "new") + day}
          day={day}
          days={days}
          plan={edit}
          sports={sports?.length ? sports : sessions.map((s) => s.sport)}
          athlete={athlete}
          busy={busy}
          setBusy={setBusy}
          save={(p) => {
            onSave(p);
            open(null);
            setNote(
              athlete
                ? "Zapisano trening w planie."
                : "Zmiany w demo znikną po odświeżeniu.",
            );
          }}
        />
      )}
      {note && <p role="status">{note}</p>}
      <div className="days">
        {days.map((d, i) => {
          const items = plans
            .filter((p) => sameDay(p.planned_start_at, d))
            .sort(
              (a, b) =>
                +new Date(a.planned_start_at) - +new Date(b.planned_start_at),
            );
          const rides = sessions.filter(
            (s) =>
              sameDay(s.start_at, d) &&
              !items.some((p) => p.actual_id === s.id),
          );
          return (
            <article key={i}>
              <button
                disabled={busy}
                aria-label={"Dodaj trening " + dateLabel(d)}
                onClick={() => open(i)}
              >
                {d.toLocaleDateString("pl-PL", {
                  weekday: "short",
                  day: "numeric",
                })}{" "}
                <span>＋</span>
              </button>
              {!items.length && !rides.length && <p>—</p>}
              {items.map((p) => (
                <div key={p.id} className="entry">
                  <small>
                    {priorities[p.priority] || p.priority}
                    {!p.workout_structure?.flexible_time &&
                      " · " + time(p.planned_start_at)}
                  </small>
                  <strong>{p.name}</strong>
                  {p.workout_structure?.heat && (
                    <small className="heatTag">
                      HEAT · {p.workout_structure.heat.minutes} min
                    </small>
                  )}
                  Plan · {duration(p.planned_duration_s)}
                  {(p.notes ||
                    targetText(p.targets) ||
                    p.workout_structure?.steps?.length ||
                    p.workout_structure?.heat) && (
                    <details>
                      <summary>Założenia</summary>
                      {p.notes}
                      {p.workout_structure?.heat && (
                        <p>
                          {p.workout_structure.heat.purpose} ·{" "}
                          {p.workout_structure.heat.monitoring}.{" "}
                          {p.workout_structure.heat.safety}
                        </p>
                      )}
                      <div>{targetText(p.targets)}</div>
                      {p.workout_structure?.steps
                        ?.filter((s) => s.type === "work")
                        .map((s, i) => (
                          <div key={i}>
                            {i + 1}. {s.duration_s / 60} min{" "}
                            {targetText(s.targets)}
                          </div>
                        ))}
                    </details>
                  )}
                  {p.actual_id ? (
                    <button
                      className="done"
                      onClick={() => onSelect(p.actual_id!)}
                    >
                      {p.match_ambiguous
                        ? "Dopasowanie do wyjaśnienia"
                        : "Wyk. " + duration(p.actual_s)}{" "}
                      ›
                      {p.actual_start && !sameDay(p.actual_start, d) && (
                        <div>{dateLabel(new Date(p.actual_start))}</div>
                      )}
                      {!p.match_ambiguous &&
                        p.actual_s != null &&
                        p.planned_duration_s != null && (
                          <div>
                            {p.actual_s === p.planned_duration_s
                              ? "Czas zgodny"
                              : (p.actual_s > p.planned_duration_s
                                  ? "+"
                                  : "−") +
                                Math.round(
                                  Math.abs(p.actual_s - p.planned_duration_s) /
                                    60,
                                ) +
                                " min"}
                          </div>
                        )}
                    </button>
                  ) : (
                    <>
                      {(p.status || "planned") === "planned" &&
                      !p.intervals_event_id ? (
                        <>
                          {d.toDateString() === new Date().toDateString() ||
                          +d < Date.now() ? (
                            <select
                              aria-label={"Realizacja " + p.name}
                              disabled={busy}
                              value={p.workout_structure?.outcome || "unknown"}
                              onChange={(e) => change(p, e.target.value)}
                            >
                              <option value="unknown">Brak dopasowania</option>
                              <option value="skipped">Pominięty</option>
                              <option value="replacement">Zastępczy</option>
                            </select>
                          ) : (
                            <p>Zaplanowany</p>
                          )}
                          {((!p.workout_structure?.type &&
                            !Object.keys(p.targets || {}).length &&
                            !p.workout_structure?.steps) ||
                            p.workout_structure?.editor === "coach-v3") &&
                            !p.training_setup_id && (
                              <div className="actions">
                                <button
                                  disabled={busy}
                                  onClick={() => open(i, p)}
                                >
                                  Edytuj
                                </button>
                                <button
                                  disabled={busy}
                                  onClick={() => change(p)}
                                >
                                  Usuń
                                </button>
                              </div>
                            )}
                        </>
                      ) : (
                        <p>Plan zewnętrzny lub zamknięty</p>
                      )}
                    </>
                  )}
                </div>
              ))}
              {rides.map((s) => (
                <button
                  key={s.id}
                  className="done"
                  onClick={() => onSelect(s.id)}
                >
                  {sport(s)} ›<div>{duration(s.duration_s)}</div>
                  {s.plan_id ? "Plan w innym dniu" : "Bez dopasowania"}
                </button>
              ))}
            </article>
          );
        })}
      </div>
    </section>
  );
}
