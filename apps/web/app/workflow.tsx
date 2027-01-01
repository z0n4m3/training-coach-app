import { useEffect, useState } from "react";
import { api, duration, monday, shift, sport } from "./journal";
import { sampleCalendar, CalendarData } from "./calendar";

export type Handoff = { text: string; serial: number; week?: 0 | 1 };
export type NextAction = {
  kind:
    | "profile"
    | "season"
    | "weekly"
    | "adjustment"
    | "tests"
    | "coach"
    | "report"
    | "sync"
    | "journal";
  title: string;
  detail: string;
  week?: 0 | 1;
  session_id?: string;
  day?: string;
};
type Version = { id: string; state: string; needs_review: boolean };
type WeekState = {
  start: string;
  draft: Version | null;
  accepted: Version | null;
  objective: string | null;
  blockers: string[];
  open_days: number;
};
type Recent = {
  id: string;
  day: string;
  sport: string;
  indoor: boolean | null;
  seconds: number | null;
  key: boolean;
  feedback: boolean;
  rpe: number | null;
  legs: number | null;
};
type TodayPlan = {
  id: string;
  name: string;
  sport: string;
  priority: string;
  seconds: number | null;
  status: string;
  objective: string | null;
  heat: boolean;
};
type Workflow = {
  today: string;
  timezone: string;
  sync: {
    status: string;
    last_success: string | null;
    allowed: boolean;
    max_age_hours: number;
  };
  coach: { configured: boolean; model: string };
  profile_blockers: string[];
  season: {
    active: Version | null;
    draft: Version | null;
    block: { name: string; objective: string; checkpoint: string } | null;
  };
  weeks: WeekState[];
  review: {
    draft: Version | null;
    accepted: Version | null;
    verdict: string | null;
    rationale: string | null;
    follow_up: string | null;
    reviewed_at: string | null;
    reviewed: boolean;
    signals: { day: string; label: string }[];
    signal_count: number;
    candidates: number;
  };
  today_plans: TodayPlan[];
  recent: Recent[];
  feedback: Recent | null;
  ftp_candidates: number;
  test_reviews: number;
  next_action: NextAction;
  knowledge: { last_attempt: string | null; enabled: boolean };
  has_chat: boolean;
};
export type DemoProgress = {
  season: boolean;
  weeks: [boolean, boolean];
  adjustment: boolean;
  adjustmentVerdict?: string;
  chat: boolean;
};
const iso = (d: Date) =>
  new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const stamp = (s?: string | null) =>
  s
    ? new Date(s).toLocaleString("pl-PL", {
        dateStyle: "short",
        timeStyle: "short",
      })
    : "Brak";
const dayLabel = (d: string) =>
  new Date(d + "T12:00:00").toLocaleDateString("pl-PL", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
const syncLabels: Record<string, string> = {
  fresh: "Dane z ostatnich 48 h",
  stale: "Import do odświeżenia",
  never: "Brak importu",
  error: "Ostatni import nieudany",
  interrupted: "Poprzedni import przerwany",
  not_configured: "Brak klucza API",
  profile_unbound: "Profil nieprzypisany",
  demo: "Dane przykładowe",
};
const buttons: Record<NextAction["kind"], string> = {
  sync: "Importuj treningi",
  journal: "Otwórz kalendarz",
  profile: "Otwórz profil",
  season: "Otwórz sezon",
  weekly: "Otwórz plan tygodnia",
  adjustment: "Otwórz korektę",
  tests: "Otwórz testy",
  coach: "Porozmawiaj z trenerem",
  report: "Otwórz raport",
};
const states: Record<string, string> = {
  matched: "Dopasowano",
  ambiguous: "Dopasowanie do wyjaśnienia",
  planned: "Zaplanowany",
  skipped: "Pominięty (deklaracja)",
  replacement: "Zastąpiony (deklaracja)",
  unknown: "Do wyjaśnienia",
  completed: "Zakończony",
};
const priorities: Record<string, string> = {
  KEY: "Kluczowy",
  SUPPORT: "Uzupełniający",
  EASY: "Łatwy",
};
const verdicts: Record<string, string> = {
  reduce: "Zmniejszenie obciążenia",
  hold: "Bez zmian",
  rebuild: "Przebudowa",
};

function demoView(
  samples: Map<number, CalendarData>,
  state: DemoProgress,
): Workflow {
  const start = monday(),
    today = iso(new Date()),
    cal = samples.get(+start) ?? sampleCalendar(start);
  const recent = cal.sessions
    .filter((s) => new Date(s.start_at) <= new Date())
    .map((s) => ({
      id: s.id,
      day: iso(new Date(s.start_at)),
      sport: s.sport,
      indoor: s.indoor,
      seconds: s.duration_s,
      key: cal.plans.some((p) => p.actual_id === s.id && p.priority === "KEY"),
      feedback: true,
      rpe: null,
      legs: null,
    }))
    .reverse();
  const version = (id: string, st: string): Version => ({
    id,
    state: st,
    needs_review: false,
  });
  const next_action: NextAction = !state.season
    ? {
        kind: "season",
        title: "Zatwierdź przykładowy sezon",
        detail: "Najpierw wybierz kierunek przygotowań.",
      }
    : !state.weeks[0] && !state.weeks[1]
      ? {
          kind: "weekly",
          title: "Zatwierdź przykładowy plan tygodnia",
          detail: "Jednostki pojawią się w dzienniku.",
          week: 1,
        }
      : !state.adjustment
        ? {
            kind: "adjustment",
            title: "Zobacz, jak trener koryguje plan",
            detail: "Przykładowe sygnały zmęczenia; zmiana wymaga akceptacji.",
          }
        : {
            kind: "coach",
            title: "Omów dalsze przygotowania",
            detail: "Korekta została przyjęta w scenariuszu demo.",
          };
  return {
    today,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    sync: {
      status: "demo",
      allowed: false,
      last_success: null,
      max_age_hours: 48,
    },
    coach: { configured: false, model: "Demo offline" },
    profile_blockers: [],
    season: {
      active: state.season ? version("season-demo", "active") : null,
      draft: !state.season ? version("season-demo", "draft") : null,
      block: state.season
        ? {
            name: "Punkt odniesienia",
            objective: "Regularność i sprawdzanie reakcji",
            checkpoint: "RPE przy podobnym obciążeniu",
          }
        : null,
    },
    weeks: [0, 1].map((i) => ({
      start: iso(shift(start, i * 7)),
      draft: null,
      accepted: state.weeks[i] ? version("week-demo" + i, "accepted") : null,
      objective: state.weeks[i]
        ? "Regularność i kontrola kosztu wysiłku"
        : null,
      blockers: [],
      open_days: 1,
    })),
    review: {
      draft: null,
      accepted: state.adjustment ? version("review-demo", "accepted") : null,
      verdict: state.adjustment ? (state.adjustmentVerdict ?? "hold") : null,
      rationale: state.adjustment
        ? state.adjustmentVerdict === "hold"
          ? "Przykładowa decyzja bez zmian."
          : "Przykładowe zmniejszenie obciążenia."
        : null,
      follow_up: state.adjustment
        ? "Sprawdź odczucia po lekkiej jeździe."
        : null,
      reviewed_at: null,
      reviewed: state.adjustment,
      signals: [
        { day: today, label: "Przykładowe podwyższone RPE i zmęczenie nóg" },
      ],
      signal_count: 1,
      candidates: 1,
    },
    today_plans: cal.plans
      .filter((p) => iso(new Date(p.planned_start_at)) === today)
      .map((p) => ({
        id: p.id,
        name: p.name,
        sport: p.sport,
        priority: p.priority,
        seconds: p.planned_duration_s,
        status: p.actual_id ? "matched" : "planned",
        objective: p.notes,
        heat: !!p.workout_structure?.heat,
      })),
    recent,
    feedback: null,
    ftp_candidates: 0,
    test_reviews: 0,
    next_action,
    knowledge: { last_attempt: null, enabled: false },
    has_chat: state.chat,
  };
}

export function WorkflowPanel({
  athlete,
  visible,
  revision,
  dirty,
  samples,
  demoProgress,
  busy,
  onAction,
  onRefresh,
  note,
}: {
  athlete: string;
  visible: boolean;
  revision: number;
  dirty: boolean;
  samples: Map<number, CalendarData>;
  demoProgress: DemoProgress;
  busy: boolean;
  onAction: (action: NextAction) => void;
  onRefresh: () => void;
  note: string;
}) {
  const [data, setData] = useState<Workflow | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    if (!visible) return;
    if (!athlete) {
      setData(demoView(samples, demoProgress));
      setError("");
      return;
    }
    let alive = true;
    setData(null);
    setError("");
    api<Workflow>("workflow?athlete_id=" + athlete)
      .then((v) => {
        if (alive) setData(v);
      })
      .catch(() => {
        if (alive)
          setError(
            "Nie udało się odczytać bieżącego stanu. Sprawdź API i migracje.",
          );
      });
    return () => {
      alive = false;
    };
  }, [athlete, visible, revision, samples, demoProgress]);
  if (!visible) return null;
  if (!data)
    return (
      <section role="status">
        {error || "Sprawdzam plan, historię i decyzje…"}{" "}
        {error && <button onClick={onRefresh}>Ponów</button>}
      </section>
    );
  const d = data,
    step = d.next_action;
  const action = (kind: NextAction["kind"], more: Partial<NextAction> = {}) =>
    onAction({ kind, title: "", detail: "", ...more });
  const ready = d.sync.status === "fresh";
  const seasonText = d.season.active
    ? d.season.active.needs_review
      ? "Wymaga aktualizacji"
      : "Zatwierdzony"
    : d.season.draft
      ? "Szkic do decyzji"
      : "Brak strategii";
  return (
    <div className="workflow">
      <div className="wfTitle">
        <div>
          <small>
            {dayLabel(d.today)} · {d.timezone}
          </small>
          <h1>Dzisiaj</h1>
        </div>
        <button onClick={onRefresh} disabled={busy}>
          ↻ Odśwież widok
        </button>
      </div>
      {!athlete && (
        <p className="demoNotice">
          Scenariusz demonstracyjny. Akceptacje i rozmowa dotyczą fikcyjnych
          danych; bez połączenia z Intervals.icu i OpenAI.
        </p>
      )}
      {dirty && (
        <div className="coachAlert">
          <p>Zapisz lub odrzuć zmiany profilu przed podejmowaniem decyzji.</p>
          <button onClick={() => action("profile")}>Wróć do profilu</button>
        </div>
      )}
      <section className="wfFocus">
        <div>
          <small>Najważniejszy następny krok</small>
          <h2>{step.title}</h2>
          <p>{step.detail}</p>
        </div>
        <button
          className="primary"
          disabled={busy || (dirty && step.kind !== "profile")}
          onClick={() => onAction(step)}
        >
          {buttons[step.kind]} →
        </button>
      </section>
      <div className="wfGrid">
        <section>
          <div className="wfHeading">
            <h2>Dzisiejsze jednostki</h2>
            <button onClick={() => action("journal")}>Otwórz kalendarz</button>
          </div>
          {!d.today_plans.length ? (
            <p className="wfMuted">
              Brak wpisów w kalendarzu. Nie oznacza to automatycznie odpoczynku
              ani zalecenia dodatkowej sesji.
            </p>
          ) : (
            d.today_plans.map((p) => (
              <article className="wfItem" key={p.id}>
                <div>
                  <strong>{p.name}</strong>
                  <small>
                    {priorities[p.priority] || p.priority} ·{" "}
                    {duration(p.seconds)}
                    {p.heat ? " · HEAT" : ""}
                  </small>
                  {p.objective && (
                    <details>
                      <summary>Założenia</summary>
                      <p>{p.objective}</p>
                    </details>
                  )}
                </div>
                <span className="wfPill">{states[p.status] || p.status}</span>
              </article>
            ))
          )}
          {d.season.block && (
            <div className="wfBlock">
              <small>
                Aktualny blok{" "}
                {d.season.active?.needs_review ? "· wymaga przeglądu" : ""}
              </small>
              <h3>{d.season.block.name}</h3>
              <p>{d.season.block.objective}</p>
              <small>Kryterium: {d.season.block.checkpoint}</small>
            </div>
          )}
        </section>
        <section>
          <div className="wfHeading">
            <h2>Reakcja i decyzja</h2>
            <button onClick={() => action("adjustment")}>Korekta</button>
          </div>
          {d.review.accepted && (
            <div className="wfDecision">
              <small>
                {d.review.reviewed
                  ? "Zatwierdzone · dane bez nowych sygnałów"
                  : "Poprzednia zatwierdzona decyzja"}
              </small>
              <strong>
                {verdicts[d.review.verdict || ""] || "Decyzja zapisana"}
              </strong>
              <p>{d.review.rationale}</p>
              {d.review.follow_up && (
                <p>
                  <b>Sprawdź dalej:</b> {d.review.follow_up}
                </p>
              )}
            </div>
          )}
          {d.review.signal_count > 0 ? (
            <>
              <p>
                <strong>
                  {d.review.signal_count}{" "}
                  {d.review.reviewed
                    ? "rozpatrzone sygnały"
                    : "sygnały do oceny"}
                </strong>
              </p>
              <ul>
                {d.review.signals.slice(0, 3).map((s, i) => (
                  <li key={i}>{s.label}</li>
                ))}
              </ul>
              {!d.review.reviewed && (
                <button disabled={dirty} onClick={() => action("adjustment")}>
                  Przygotuj decyzję
                </button>
              )}
            </>
          ) : (
            <p className="wfMuted">
              Brak sygnałów przesiewowych. Nie jest to potwierdzenie pełnej
              gotowości.
            </p>
          )}
        </section>
        <section>
          <div className="wfHeading">
            <h2>Ostatnie wykonanie</h2>
            <button onClick={() => action("coach")}>Omów z trenerem</button>
          </div>
          {d.feedback && (
            <div className="wfFeedback">
              <strong>Raport może pomóc w interpretacji</strong>
              <p>Nie musisz raportować każdej spokojnej jazdy.</p>
              <button
                onClick={() =>
                  action("report", {
                    session_id: d.feedback!.id,
                    day: d.feedback!.day,
                  })
                }
              >
                Uzupełnij odczucia
              </button>
            </div>
          )}
          {!d.recent.length ? (
            <p className="wfMuted">
              Brak dostępnych sesji z ostatnich siedmiu dni.
            </p>
          ) : (
            d.recent.slice(0, 4).map((s) => (
              <button
                className="wfSession"
                key={s.id}
                onClick={() =>
                  action("report", { session_id: s.id, day: s.day })
                }
              >
                <div>
                  <b>
                    {sport(s)}
                    {s.key ? " · Kluczowy" : ""}
                  </b>
                  <small>
                    {dayLabel(s.day)} · {duration(s.seconds)}
                  </small>
                </div>
                <span>
                  {s.rpe != null
                    ? "RPE " + s.rpe
                    : s.feedback
                      ? "Raport"
                      : "Bez raportu"}{" "}
                  ›
                </span>
              </button>
            ))
          )}
        </section>
        <section>
          <div className="wfHeading">
            <h2>Plan i progres</h2>
            <button onClick={() => action("season")}>Sezon</button>
          </div>
          <article className="wfItem">
            <div>
              <strong>Strategia sezonu</strong>
              <small>{seasonText}</small>
            </div>
            <button onClick={() => action("season")}>Sprawdź</button>
          </article>
          {d.weeks.map((w, i) => (
            <article className="wfItem" key={w.start}>
              <div>
                <strong>
                  {i === 0 ? "Bieżący tydzień" : "Następny tydzień"}
                </strong>
                <small>
                  {w.draft
                    ? w.draft.needs_review
                      ? "Szkic nieaktualny"
                      : "Szkic do decyzji"
                    : w.accepted
                      ? "Plan zatwierdzony"
                      : w.blockers.length
                        ? "Brak warunków"
                        : "Do zaplanowania"}
                </small>
              </div>
              <button
                onClick={() => action("weekly", { week: i === 0 ? 0 : 1 })}
              >
                Otwórz
              </button>
            </article>
          ))}
          <article className="wfItem">
            <div>
              <strong>Testy wydolnościowe</strong>
              <small>
                {d.ftp_candidates
                  ? d.ftp_candidates + " propozycje FTP do oceny"
                  : d.test_reviews
                    ? "Rozważ powtórzenie testu"
                    : "Sprawdź historię i progres"}
              </small>
            </div>
            <button onClick={() => action("tests")}>Otwórz</button>
          </article>
        </section>
      </div>
      <section>
        <div className="wfHeading">
          <h2>Połączenia i aktualność danych</h2>
          <button onClick={() => action("profile")}>Profil</button>
        </div>
        <div className="wfConnections">
          <div>
            <strong>Intervals.icu</strong>
            <span className={ready ? "wfOk" : "wfMuted"}>
              {syncLabels[d.sync.status] || d.sync.status}
            </span>
            <small>Udany import: {stamp(d.sync.last_success)}</small>
            {athlete && (
              <button
                disabled={!d.sync.allowed || busy}
                onClick={() => action("sync")}
              >
                {busy ? "Import w toku…" : "Importuj 30 dni"}
              </button>
            )}
          </div>
          <div>
            <strong>Trener AI</strong>
            <span className={d.coach.configured ? "wfOk" : "wfMuted"}>
              {d.coach.configured
                ? "Klucz skonfigurowany"
                : athlete
                  ? "Brak klucza API"
                  : "Demo offline"}
            </span>
            <small>
              {d.coach.configured
                ? d.coach.model + " · połączenie weryfikowane podczas zapytania"
                : "Przykładowe odpowiedzi bez modelu"}
            </small>
            <button onClick={() => action("coach")}>Rozmowa</button>
          </div>
          <div>
            <strong>Wiedza trenerska</strong>
            <span>
              {d.knowledge.enabled
                ? "Aktualizacja przy użyciu"
                : "Katalog lokalny"}
            </span>
            <small>Ostatnia próba: {stamp(d.knowledge.last_attempt)}</small>
            <button
              onClick={() =>
                action("coach", {
                  detail: "Sprawdź, jakie dowody wspierają bieżący plan.",
                })
              }
            >
              Zapytaj trenera
            </button>
          </div>
        </div>
        {note && <p role="status">{note}</p>}
        {athlete && (
          <details>
            <summary>Konfiguracja prywatnej instalacji</summary>
            <p>
              Klucze ustaw w serwerowym pliku .env: INTERVALS_API_KEY,
              INTERVALS_ATHLETE_ID oraz OPENAI_API_KEY. Nie wklejaj ich do
              rozmowy ani do GitHub.
            </p>
            <p>
              Przy kilku lokalnych profilach ustaw INTERVALS_LOCAL_ATHLETE_ID
              tylko dla profilu, którego dane mają być importowane. UUID tego
              profilu:
            </p>
            <code className="wfId">{athlete}</code>
            <p>
              Po zmianie konfiguracji uruchom ponownie API. Sam status klucza
              nie potwierdza jeszcze poprawnego połączenia. Nie udostępniaj
              portów publicznie.
            </p>
          </details>
        )}
      </section>
    </div>
  );
}
