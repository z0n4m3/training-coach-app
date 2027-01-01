import type { Handoff } from "./workflow";
import { useEffect, useState } from "react";
import { CalendarData, Plan, sampleCalendar } from "./calendar";
import { priorities, targetText, Targets, Structure } from "./editor";
import { api, duration, monday, shift } from "./journal";
import { Sources, Source } from "./knowledge";
import foundation from "./knowledge-sample.json";

type Workout = {
  name: string;
  sport: string;
  priority: string;
  environment: string | null;
  planned_duration_s: number;
  objective: string;
  notes: string;
  checkpoint: string;
  adjustment: string;
  reference_text: string;
  targets: Targets;
  workout_structure: Structure;
};
type Day = {
  day: string;
  minutes: number | null;
  remaining_minutes: number;
  blocked: string[];
  block: { name: string; objective: string; checkpoint: string } | null;
  goals: { name: string; priority: string }[];
  tests: { name: string; protocol: string }[];
  planned: { name: string; seconds: number | null; priority: string }[];
  actual: { sport: string; seconds: number | null }[];
};
type Proposal = {
  objective: string;
  reasoning: string;
  adjustment: string;
  questions: string[];
  sources?: Source[];
  days: { day: string; reason: string; sessions: Workout[] }[];
};
type Version = {
  id: string;
  state: string;
  proposal: Proposal;
  needs_review: boolean;
};
type Data = {
  week: string;
  enabled: boolean;
  model: string;
  blockers: string[];
  days: Day[];
  context: unknown;
  references: unknown;
  draft: Version | null;
  accepted: Version | null;
};
const iso = (d: Date) =>
  new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const asDate = (day: string) => new Date(day + "T00:00:00");
const names: Record<string, string> = {
  cycling: "Kolarstwo",
  strength: "Siła",
  mobility: "Mobilność",
};
const dayLabel = (day: string) =>
  asDate(day).toLocaleDateString("pl-PL", {
    weekday: "long",
    day: "numeric",
    month: "short",
  });
const stepLabel: Record<string, string> = {
  warmup: "Rozgrzewka",
  work: "Praca",
  recovery: "Przerwa",
  cooldown: "Schłodzenie",
};

function sample(offset: number, samples: Map<number, CalendarData>): Data {
  const start = shift(monday(), offset * 7);
  const cal =
    samples.get(+start) ??
    (offset === 0 ? sampleCalendar(start) : { plans: [], sessions: [] });
  const days: Day[] = [60, 75, 45, 80, 0, 180, 90].map((minutes, i) => {
    const day = iso(shift(start, i));
    const planned = cal.plans
      .filter((p) => iso(new Date(p.planned_start_at)) === day)
      .map((p) => ({
        name: p.name,
        seconds: p.planned_duration_s,
        priority: p.priority,
      }));
    const actual = cal.sessions
      .filter((s) => iso(new Date(s.start_at)) === day)
      .map((s) => ({ sport: s.sport, seconds: s.duration_s }));
    const remaining = planned.some((p) => p.seconds === null)
      ? 0
      : Math.max(
          0,
          minutes -
            Math.ceil(
              planned.reduce((sum, p) => sum + (p.seconds ?? 0), 0) / 60,
            ),
        );
    return {
      day,
      minutes,
      remaining_minutes: remaining,
      planned,
      actual,
      goals: [],
      tests: [],
      blocked: [
        day < iso(new Date()) && "Dzień miniony",
        planned.length > 0 &&
          !remaining &&
          "Istniejący plan wykorzystuje dostępny czas",
        actual.length > 0 && "Wykonany trening",
        !minutes && "Dzień wolny",
      ].filter(Boolean) as string[],
      block: {
        name: "Baza tlenowa",
        objective: "Regularność i spokojne zwiększanie objętości",
        checkpoint: "Porównanie RPE na podobnych jazdach",
      },
    };
  });
  const workouts = [
    ["Mobilność", "mobility", "EASY", 15],
    ["Wytrzymałość tlenowa + HEAT", "cycling", "SUPPORT", 60],
    ["Siła", "strength", "SUPPORT", 40],
    ["Tempo 3 × 10 min", "cycling", "KEY", 70],
    ["", "", "", 0],
    ["Długa jazda", "cycling", "KEY", 150],
    ["Lekka jazda", "cycling", "EASY", 60],
  ] as const;
  const proposal: Proposal = {
    objective: "Regularność i kontrola kosztu wysiłku",
    reasoning:
      "Przykładowy tydzień łączy spokojną objętość z jednym kontrolowanym bodźcem tempo. Długa jazda sprawdza samopoczucie pod koniec wysiłku.",
    adjustment:
      "Jeśli odczuwalny koszt jazdy odbiega od typowego, ogranicz czas lub intensywność i opisz to w raporcie.",
    questions: ["Jak zmienia się RPE w ostatnich 30 minutach długiej jazdy?"],
    sources: foundation.filter(
      (s) => s.id === "heat-ioc" || s.id === "load-ioc",
    ),
    days: days.map((d, i) => {
      const [name, sport, priority, minutes] = workouts[i];
      if (
        d.blocked.length ||
        !minutes ||
        minutes > d.remaining_minutes ||
        d.planned.some((p) => p.name === name)
      )
        return {
          day: d.day,
          reason: d.blocked.join(" · ") || "Odpoczynek",
          sessions: [],
        };
      const intervals = i === 3;
      const rpe = i === 3 ? { min: 4, max: 5 } : { min: 2, max: 3 };
      const workout: Workout = {
        name,
        sport,
        priority,
        environment:
          sport === "cycling"
            ? i === 5 || i === 6
              ? "outdoor"
              : "indoor"
            : null,
        planned_duration_s: minutes * 60,
        objective: i === 5 ? "Utrzymanie tempa i pozycji" : name,
        notes:
          sport === "strength"
            ? "Przykładowe ćwiczenia: przysiad, RDL, wiosłowanie. 2 × 8, z zapasem 3 powtórzeń."
            : "Kontroluj odczuwalny wysiłek.",
        checkpoint: "Zapisz RPE końcowe i odczucia w nogach.",
        adjustment: "Skróć przy nietypowym zmęczeniu.",
        reference_text: "",
        targets: { rpe },
        workout_structure: {
          editor: "coach-v3",
          flexible_time: true,
          type: intervals ? "intervals" : "steady",
        },
      };
      if (i === 1)
        workout.workout_structure.heat = {
          minutes: 25,
          purpose: "Fikcyjna ekspozycja w ramach łatwej jazdy",
          monitoring: "RPE, samopoczucie i reakcja na ciepło",
          safety:
            "Tylko przy dobrym samopoczuciu i możliwości schłodzenia. Przerwij przy objawach.",
          source_id: "heat-ioc",
        };
      if (intervals)
        workout.workout_structure.steps = [
          { type: "warmup", duration_s: 1200 },
          { type: "work", duration_s: 600, targets: { rpe } },
          { type: "recovery", duration_s: 300 },
          { type: "work", duration_s: 600, targets: { rpe } },
          { type: "recovery", duration_s: 300 },
          { type: "work", duration_s: 600, targets: { rpe } },
          { type: "cooldown", duration_s: 600 },
        ];
      return {
        day: d.day,
        reason:
          i === 5 ? "Główny bodziec objętościowy" : "Wsparcie celu tygodnia",
        sessions: [workout],
      };
    }),
  };
  return {
    week: iso(start),
    enabled: false,
    model: "Demo",
    days,
    context: {},
    references: {},
    blockers: days.every((d) => d.blocked.length) ? ["Brak wolnych dni."] : [],
    accepted: null,
    draft: { id: "example", state: "draft", proposal, needs_review: false },
  };
}

export function WeeklyPlanner({
  athlete,
  visible,
  dirty,
  samples,
  season,
  profile,
  openWeek,
  onChanged,
  request,
  revision,
}: {
  athlete: string;
  visible: boolean;
  dirty: boolean;
  samples: Map<number, CalendarData>;
  season: () => void;
  profile: () => void;
  openWeek: (d: Date) => void;
  onChanged: (week: 0 | 1) => void;
  request?: Handoff | null;
  revision?: number;
}) {
  const [offset, setOffset] = useState(1);
  const [data, setData] = useState<Data | null>(null);
  const [remarks, setRemarks] = useState("");
  const [share, setShare] = useState(false);
  const [heat, setHeat] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const demoVersions = useState(new Map<number, Data>())[0];
  useEffect(() => {
    if (!request) return;
    if (request.week !== undefined) setOffset(request.week);
    if (request.text) setRemarks((old) => old || request.text);
    setShare(false);
  }, [request]);
  const url = "weekly-plan?athlete_id=" + athlete + "&week=" + offset;
  useEffect(() => {
    if (!visible) return;
    let active = true;
    setError("");
    if (!athlete) {
      const fresh = sample(offset, samples);
      const old = demoVersions.get(offset);
      if (old) {
        const conflict = old.draft?.proposal.days.some(
          (d, i) =>
            d.sessions.length > 0 &&
            (fresh.days[i].blocked.length > 0 ||
              d.sessions.reduce((sum, w) => sum + w.planned_duration_s, 0) >
                fresh.days[i].remaining_minutes * 60 ||
              d.sessions.some((w) =>
                fresh.days[i].planned.some((p) => p.name === w.name),
              )),
        );
        setData({
          ...fresh,
          accepted: old.accepted,
          draft: old.draft ? { ...old.draft, needs_review: !!conflict } : null,
        });
      } else setData(fresh);
    } else {
      setData(null);
      api<Data>(url)
        .then((v) => {
          if (active) setData(v);
        })
        .catch(() => {
          if (active)
            setError("Nie udało się odczytać planu. Sprawdź API i migracje.");
        });
    }
    return () => {
      active = false;
    };
  }, [visible, url, reload, revision]);
  const draft = data?.draft;
  const current = draft ?? data?.accepted;
  const proposal = current?.proposal;
  const proposed = draft?.proposal.days.flatMap((d) => d.sessions) ?? [];
  const total = proposed.reduce((a, s) => a + s.planned_duration_s, 0);
  const existing = data?.days.flatMap((d) => d.planned) ?? [];
  const existingSeconds = existing.some((p) => p.seconds == null)
    ? null
    : existing.reduce((sum, p) => sum + (p.seconds ?? 0), 0);
  async function act(kind: "generate" | "accept" | "reject") {
    if (!data) return;
    setBusy(true);
    setError("");
    try {
      if (!athlete) {
        let next: Data;
        if (kind === "generate") {
          next = { ...sample(offset, samples), accepted: data.accepted };
        } else if (kind === "reject") {
          next = { ...data, draft: null };
        } else if (draft) {
          const start = asDate(data.week);
          const cal =
            samples.get(+start) ??
            (offset === 0
              ? sampleCalendar(start)
              : { plans: [], sessions: [] });
          const added: Plan[] = draft.proposal.days.flatMap((d, i) =>
            d.sessions.map((w, j) => ({
              id: "ai-demo-" + data.week + "-" + i + "-" + j,
              planned_start_at: new Date(d.day + "T12:00:00").toISOString(),
              name: w.name,
              sport: w.sport,
              priority: w.priority,
              planned_duration_s: w.planned_duration_s,
              targets: w.targets,
              workout_structure: w.workout_structure,
              notes: [
                w.environment,
                w.objective,
                w.notes,
                w.checkpoint,
                w.adjustment,
              ]
                .filter(Boolean)
                .join(" · "),
              actual_id: null,
              actual_start: null,
              actual_s: null,
            })),
          );
          samples.set(+start, { ...cal, plans: [...cal.plans, ...added] });
          next = {
            ...sample(offset, samples),
            draft: null,
            accepted: { ...draft, state: "accepted" },
          };
        } else return;
        demoVersions.set(offset, next);
        setData(next);
      } else {
        if (kind === "generate")
          await api(url, "POST", {
            remarks,
            share_context: share,
            heat_ready: heat,
          });
        else
          await api(
            "weekly-plan/" + draft!.id + "?athlete_id=" + athlete,
            "PATCH",
            { action: kind },
          );
        setData(await api<Data>(url));
      }
      if (kind === "accept") onChanged(offset === 0 ? 0 : 1);
      setShare(false);
      setHeat(false);
      setRemarks("");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      setError(
        msg.includes("409")
          ? "Kalendarz, profil lub dane treningowe się zmieniły. Odśwież i przygotuj nowy szkic."
          : msg.includes("502")
            ? "Model nie zwrócił planu spełniającego wymagania. Spróbuj ponownie."
            : "Nie udało się potwierdzić operacji. Odśwież dane przed ponowieniem.",
      );
    } finally {
      setBusy(false);
    }
  }
  return !visible ? null : (
    <div className="season weeklyPlanner">
      {!athlete && (
        <p className="demoNotice">
          Podgląd offline · przykładowy plan bez wywołania AI. Zatwierdzenie
          doda jednostki do kalendarza demo.
        </p>
      )}
      <div className="seasonTop">
        <div>
          <small>Plan tygodnia</small>
          <h2>
            {data
              ? dayLabel(data.week) +
                " – " +
                dayLabel(iso(shift(asDate(data.week), 6)))
              : "Przygotuj plan"}
          </h2>
        </div>
        <div className="controls">
          <button
            aria-pressed={offset === 0}
            disabled={busy || offset === 0}
            onClick={() => {
              setData(null);
              setShare(false);
              setOffset(0);
            }}
          >
            Bieżący
          </button>
          <button
            aria-pressed={offset === 1}
            disabled={busy || offset === 1}
            onClick={() => {
              setData(null);
              setShare(false);
              setOffset(1);
            }}
          >
            Następny
          </button>
          <button disabled={busy} onClick={() => setReload((r) => r + 1)}>
            Odśwież
          </button>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {!data ? (
        <section>{error ? "Spróbuj odświeżyć." : "Pobieram dane…"}</section>
      ) : (
        <>
          {proposal && (
            <section className="hero">
              <div>
                <small>
                  {draft ? "Propozycja trenera" : "Plan zatwierdzony"}
                </small>
                <h2>{proposal.objective}</h2>
                <p>{proposal.reasoning}</p>
              </div>
              <div>
                <small>{draft ? "Nowe jednostki" : "Wpisy w kalendarzu"}</small>
                <h2>{draft ? proposed.length : existing.length}</h2>
                <p>{draft ? duration(total) : "Sprawdź kalendarz"}</p>
              </div>
            </section>
          )}
          {draft && (
            <p className="weeklyBalance">
              Istniejący plan · {existing.length} jednostek ·{" "}
              {existingSeconds === null
                ? "brak pełnych danych"
                : duration(existingSeconds)}
              . Po zatwierdzeniu ·{" "}
              {existingSeconds === null
                ? "czas niepełny"
                : duration(existingSeconds + total)}
              .
            </p>
          )}
          <div className="seasonGrid">
            <div>
              {data.days.map((d) => {
                const day = draft?.proposal.days.find((p) => p.day === d.day);
                const acceptedDay =
                  !draft &&
                  data.accepted?.proposal.days.find((p) => p.day === d.day);
                return (
                  <section className="weeklyDay" key={d.day}>
                    <div className="weeklyDayHeader">
                      <div>
                        <small>{d.block?.name || "Poza blokiem"}</small>
                        <h3>{dayLabel(d.day)}</h3>
                      </div>
                      <span>
                        {d.minutes == null
                          ? "Brak danych"
                          : d.minutes +
                            " min dostępności · " +
                            (d.blocked.length ? 0 : d.remaining_minutes) +
                            " min wolnych"}
                      </span>
                    </div>
                    {!!d.blocked.length && (
                      <p className="dayReserved">{d.blocked.join(" · ")}</p>
                    )}
                    {d.goals.map((g, i) => (
                      <p key={i}>
                        <b>
                          {g.priority} · {g.name}
                        </b>
                      </p>
                    ))}
                    {d.tests.map((t, i) => (
                      <p key={i}>Test sezonu · {t.name}</p>
                    ))}
                    {d.planned.map((p, i) => (
                      <div className="existingWorkout" key={i}>
                        Z kalendarza · {p.name} · {duration(p.seconds)}
                      </div>
                    ))}
                    {d.actual.map((s, i) => (
                      <div className="existingWorkout" key={i}>
                        Wykonano · {names[s.sport] || s.sport} ·{" "}
                        {duration(s.seconds)}
                      </div>
                    ))}
                    {day && <p>{day.reason}</p>}
                    {acceptedDay && (
                      <p>
                        <small>Uzasadnienie zatwierdzonego planu</small>{" "}
                        {acceptedDay.reason}
                      </p>
                    )}
                    {day?.sessions.map((w, i) => (
                      <article className="proposedWorkout" key={i}>
                        <div className="weeklyDayHeader">
                          <small>
                            {priorities[w.priority]} · {names[w.sport]}
                            {w.environment && " · " + w.environment}
                          </small>
                          <strong>{duration(w.planned_duration_s)}</strong>
                        </div>
                        <h3>{w.name}</h3>
                        {w.workout_structure.heat && (
                          <p className="heatTag">
                            HEAT · {w.workout_structure.heat.minutes} min w
                            ramach jednostki
                          </p>
                        )}
                        <p>{w.objective}</p>
                        <p className="targetLine">
                          {targetText(w.targets)}
                          {w.reference_text && " · " + w.reference_text}
                        </p>
                        <details>
                          <summary>Realizacja i kryteria oceny</summary>
                          {w.workout_structure.steps?.map((s, j) => (
                            <div key={j} className="weeklyStep">
                              <span>{stepLabel[s.type]}</span>
                              <b>{s.duration_s / 60} min</b>
                              <span>{targetText(s.targets)}</span>
                            </div>
                          ))}
                          <p>{w.notes}</p>
                          {w.workout_structure.heat && (
                            <p>
                              {w.workout_structure.heat.purpose} ·{" "}
                              {w.workout_structure.heat.monitoring}.{" "}
                              {w.workout_structure.heat.safety}
                            </p>
                          )}
                          <p>
                            <b>Ocena</b> {w.checkpoint}
                          </p>
                          <p>
                            <b>Jeśli trzeba zmienić</b> {w.adjustment}
                          </p>
                        </details>
                      </article>
                    ))}
                    {!d.blocked.length && !day && !acceptedDay && (
                      <p>Wolny dzień</p>
                    )}
                  </section>
                );
              })}
            </div>
            <div>
              {proposal && (
                <section>
                  <h2>Jak reagować?</h2>
                  <p>{proposal.adjustment}</p>
                  <Sources sources={proposal.sources} />
                  {proposal.questions.map((q, i) => (
                    <p key={i}>• {q}</p>
                  ))}
                  {draft && (
                    <>
                      <p>
                        Istniejące wpisy pozostają bez zmian. Zatwierdzenie doda
                        wyłącznie powyższe nowe jednostki.
                      </p>
                      {draft.needs_review && (
                        <p role="alert">
                          Szkic wymaga ponownego wygenerowania po zmianie
                          danych.
                        </p>
                      )}
                      <button
                        className="primary"
                        disabled={
                          busy ||
                          dirty ||
                          draft.needs_review ||
                          !!data.blockers.length
                        }
                        onClick={() => act("accept")}
                      >
                        Zatwierdź i zapisz plan
                      </button>
                      <button disabled={busy} onClick={() => act("reject")}>
                        Odrzuć szkic
                      </button>
                    </>
                  )}
                  {!draft && data.accepted && (
                    <button
                      className="primary"
                      onClick={() => openWeek(asDate(data.week))}
                    >
                      Przejdź do kalendarza
                    </button>
                  )}
                </section>
              )}
              {!!data.blockers.length && (
                <section>
                  <h2>Przed generowaniem</h2>
                  {data.blockers.map((b) => (
                    <p key={b}>{b}</p>
                  ))}
                  {athlete && (
                    <div className="controls">
                      <button onClick={season}>Sezon</button>
                      <button onClick={profile}>Profil</button>
                    </div>
                  )}
                </section>
              )}
              <section>
                <small>{data.model}</small>
                <h2>{draft ? "Uwagi do planu" : "Nowa propozycja"}</h2>
                {request?.text && (
                  <div className="wfTransfer">
                    <small>
                      Uwagi z rozmowy są materiałem do ponownej oceny.
                    </small>
                    <div>
                      <button
                        disabled={busy}
                        onClick={() => {
                          if (
                            !remarks ||
                            confirm("Zastąpić bieżące uwagi tekstem z rozmowy?")
                          )
                            setRemarks(request.text);
                        }}
                      >
                        Wstaw uwagi z rozmowy
                      </button>
                    </div>
                  </div>
                )}
                <label>
                  Co trener ma uwzględnić?
                  <textarea
                    value={remarks}
                    onChange={(e) => setRemarks(e.target.value)}
                    maxLength={1500}
                    rows={4}
                    disabled={!athlete || busy}
                    placeholder={
                      athlete
                        ? "Np. w czwartek delegacja, piątek wolny…"
                        : "W demo odpowiedź AI jest stała."
                    }
                  />
                </label>
                {athlete && (
                  <>
                    {!data.enabled && (
                      <p>Uzupełnij klucz OpenAI na serwerze.</p>
                    )}
                    <label className="consent">
                      <input
                        type="checkbox"
                        checked={heat}
                        onChange={(e) => setHeat(e.target.checked)}
                        disabled={busy}
                      />{" "}
                      Jestem gotowy na ewentualny HEAT, bez objawów choroby i z
                      dostępem do płynów oraz chłodzenia.
                    </label>
                    <details>
                      <summary>Dane dołączane do zapytania</summary>
                      <pre>
                        {JSON.stringify(
                          {
                            context: data.context,
                            days: data.days,
                            references: data.references,
                            previous_draft: draft?.proposal,
                            remarks,
                            heat_ready: heat,
                          },
                          null,
                          2,
                        )}
                      </pre>
                    </details>
                    <label className="consent">
                      <input
                        type="checkbox"
                        checked={share}
                        onChange={(e) => setShare(e.target.checked)}
                        disabled={busy}
                      />{" "}
                      Wyślij dane trenera i uwagi do płatnego API OpenAI.
                    </label>
                  </>
                )}
                <button
                  className="primary"
                  disabled={
                    busy ||
                    dirty ||
                    !!data.blockers.length ||
                    (!!athlete && (!data.enabled || !share))
                  }
                  onClick={() => act("generate")}
                >
                  {busy
                    ? "Trwa operacja…"
                    : draft
                      ? "Przygotuj nową wersję"
                      : "Wygeneruj plan"}
                </button>
                {dirty && (
                  <p>Zapisz lub odrzuć zmiany profilu przed generowaniem.</p>
                )}
              </section>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
