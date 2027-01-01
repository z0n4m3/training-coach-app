"use client";
import { Adjustment, Signal } from "./adjustment";
import {
  WorkflowPanel,
  type NextAction,
  type Handoff,
  type DemoProgress,
} from "./workflow";
import { Knowledge } from "./knowledge";
import { WeeklyPlanner } from "./weekly-plan";
import { Season } from "./season";
import { Chat, TEST_REVIEW_QUESTION } from "./chat";
import { ProfilePanel } from "./profile";
import { Coach } from "./coach";
import { QualityPanel } from "./quality";
import { TestLab } from "./test-lab";
import Calendar, { Plan, CalendarData, sampleCalendar } from "./calendar";
import { useState, useRef, useEffect, FormEvent } from "react";
import {
  api,
  Profile,
  Session,
  Feedback,
  Detail,
  shift,
  monday,
  message,
  duration,
  value,
  sport,
  dateLabel,
  demo,
} from "./journal";

function Report({
  item,
  athlete,
  plan,
  onFeedback,
  onDiscuss,
}: {
  item: Detail;
  onFeedback: () => void;
  onDiscuss: (item: Detail) => void;
  athlete: string;
  plan?: Plan;
}) {
  const [feedback, setFeedback] = useState(item.feedback);
  const [saving, setSaving] = useState(false),
    [note, setNote] = useState("");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const num = (k: string) =>
      form.get(k) === "" ? null : Number(form.get(k));
    setSaving(true);
    setNote("");
    try {
      const result = await api<Feedback>(
        "sessions/" + item.id + "/feedback?athlete_id=" + athlete,
        "PATCH",
        {
          rpe: num("rpe"),
          leg_fatigue: num("legs"),
          comment: form.get("comment") || null,
        },
      );
      setFeedback(result);
      setNote("Raport zapisany");
      onFeedback();
    } catch (e) {
      setNote(message(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <small>
        {dateLabel(new Date(item.start_at))} · {sport(item)}
      </small>
      <h2>{item.sources.find((s) => s.name)?.name || sport(item)}</h2>
      <p>
        {item.sources
          .map((s) => [s.recording_source, s.sport].filter(Boolean).join(" · "))
          .filter(Boolean)
          .join(" + ")}
      </p>
      <div className="metrics">
        {Object.entries({
          "Śr. moc": value(item.avg_power_w, "W"),
          "Moc NP": value(item.normalized_power_w, "W"),
          "Śr. tętno": value(item.avg_hr_bpm, "bpm"),
          Kadencja: value(item.avg_cadence_rpm, "rpm"),
          Praca: value(item.work_kj, "kJ"),
          Obciążenie: value(item.training_load, ""),
        }).map(([label, v]) => (
          <div key={label}>
            {label}
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      <Coach item={item} plan={plan} feedback={feedback} />
      <QualityPanel item={item} athlete={athlete} onChanged={onFeedback} />
      <h3>Jak poszedł trening?</h3>
      <button onClick={() => onDiscuss({ ...item, feedback })}>
        Omów tę sesję z trenerem
      </button>
      <form onSubmit={submit}>
        <fieldset disabled={saving || !athlete}>
          <div className="pair">
            <label>
              RPE · 0–10
              <input
                name="rpe"
                type="number"
                step="0.5"
                min="0"
                max="10"
                defaultValue={item.feedback?.rpe ?? ""}
              />
            </label>
            <label>
              Zmęczenie nóg · 0–5
              <input
                name="legs"
                type="number"
                step="0.5"
                min="0"
                max="5"
                defaultValue={item.feedback?.leg_fatigue ?? ""}
              />
            </label>
          </div>
          <label>
            Komentarz
            <textarea
              name="comment"
              rows={3}
              maxLength={5000}
              placeholder="Co było dziś najtrudniejsze?"
              defaultValue={item.feedback?.comment ?? ""}
            />
          </label>
          <button className="primary">
            {saving ? "Zapisywanie…" : "Zapisz raport"}
          </button>
        </fieldset>
        <p role="status">
          {athlete ? note : "Zapis dostępny na własnym profilu."}
        </p>
      </form>
    </>
  );
}

function Week({
  athlete,
  start,
  samples,
  onFeedback,
  initialSelection,
  onDiscuss,
  onChanged,
}: {
  athlete: string;
  onFeedback: () => void;
  initialSelection?: string;
  onDiscuss: (item: Detail) => void;
  onChanged: () => void;
  start: Date;
  samples: Map<number, CalendarData>;
}) {
  const [{ sessions, plans, sports }, setData] = useState<CalendarData>({
      sessions: [],
      plans: [],
    }),
    [selected, select] = useState(""),
    [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState(""),
    [loaded, ready] = useState(false);
  useEffect(() => {
    let active = true;
    async function load() {
      const params = new URLSearchParams({
        athlete_id: athlete,
        start: start.toISOString(),
        end: shift(start, 7).toISOString(),
      });
      const result = athlete
        ? await api<CalendarData>("calendar?" + params)
        : (samples.get(+start) ??
          (+start === +monday()
            ? sampleCalendar(start)
            : { plans: [], sessions: [] }));
      const rows = result.sessions;
      if (active) {
        setData(result);
        select(
          rows.find((s) => s.id === initialSelection)?.id || rows[0]?.id || "",
        );
        ready(true);
      }
    }
    load().catch((e) => {
      if (active) setError(message(e));
    });
    return () => {
      active = false;
    };
  }, [start, athlete, samples]);
  useEffect(() => {
    if (!selected) return;
    let active = true;
    setDetail(null);
    setError("");
    if (!athlete) setDetail(demo(start).find((s) => s.id === selected)!);
    else
      api<Detail>("sessions/" + selected + "?athlete_id=" + athlete)
        .then((d) => {
          if (active) setDetail(d);
        })
        .catch((e) => {
          if (active) setError(message(e));
        });
    return () => {
      active = false;
    };
  }, [selected, athlete, start]);
  if (!loaded) return <p role="status">{error || "Pobieranie treningów…"}</p>;
  const calendar = (
    <Calendar
      start={start}
      athlete={athlete}
      sessions={sessions}
      sports={sports}
      plans={plans}
      onSave={(plan, remove) => {
        const remaining = plans.filter((p) => p.id !== plan.id);
        const result = {
          sessions,
          sports,
          plans: remove ? remaining : [...remaining, plan],
        };
        if (!athlete) samples.set(+start, result);
        setData(result);
        onChanged();
      }}
      onSelect={(id) => {
        select(id);
        document
          .getElementById("report")
          ?.scrollIntoView({ behavior: "smooth" });
      }}
    />
  );
  if (!sessions.length && !selected)
    return (
      <>
        {calendar}
        <section>
          <h2>Brak wykonanych treningów w tym tygodniu</h2>
          <p>
            {athlete
              ? "Zaimportuj treningi lub wybierz inny tydzień."
              : "Możesz dodać trening albo wrócić do bieżącego tygodnia."}
          </p>
        </section>
      </>
    );
  function sum(
    key: "duration_s" | "distance_m" | "elevation_m",
    rows = sessions,
  ) {
    const nums = rows.flatMap((s) => (s[key] == null ? [] : [s[key]]));
    return nums.length ? nums.reduce((a, b) => a + b, 0) : null;
  }
  const dist = sum("distance_m");
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = shift(start, i);
    const rows = sessions.filter(
      (s) => new Date(s.start_at).toDateString() === d.toDateString(),
    );
    return { d, seconds: sum("duration_s", rows), count: rows.length };
  });
  const max = Math.max(1, ...days.map((d) => d.seconds || 0));
  return (
    <>
      <div className="hero">
        <div>
          <small>Czas wykonanych treningów</small>
          <h1>{duration(sum("duration_s"))}</h1>
          <div className="totals">
            <div>
              Treningi<strong>{sessions.length}</strong>
            </div>
            <div>
              Dystans
              <strong>
                {value(dist == null ? null : dist / 1000, "km", 1)}
              </strong>
            </div>
            <div>
              Wznios<strong>{value(sum("elevation_m"), "m")}</strong>
            </div>
          </div>
        </div>
        <div className="chart" aria-label="Minuty treningu dziennie">
          {days.map(({ d, seconds, count }) => (
            <div key={+d} title={dateLabel(d)}>
              <b>
                {seconds == null
                  ? count
                    ? "?"
                    : "–"
                  : Math.round(seconds / 60) + "′"}
              </b>
              <i
                style={{
                  height: seconds ? Math.max(3, (seconds / max) * 92) : 2,
                }}
              />
              <span>{d.toLocaleDateString("pl-PL", { weekday: "short" })}</span>
            </div>
          ))}
        </div>
      </div>
      {sessions.some(
        (s) =>
          s.distance_m == null || s.duration_s == null || s.elevation_m == null,
      ) && <p>Sumy obejmują tylko dostępne pomiary.</p>}
      {calendar}
      <div className="grid">
        <section>
          <small>Dziennik</small>
          <h2>Treningi tygodnia</h2>
          {sessions.map((s) => (
            <button
              key={s.id}
              className="row"
              aria-pressed={selected === s.id}
              onClick={() => select(s.id)}
            >
              <span>{dateLabel(new Date(s.start_at))}</span>
              <div>
                <strong>{sport(s)}</strong>
                {new Date(s.start_at).toLocaleTimeString("pl-PL", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </div>
              <div>
                <strong>{duration(s.duration_s)}</strong>
                {value(
                  s.distance_m == null ? null : s.distance_m / 1000,
                  "km",
                  1,
                )}
              </div>
              <b>›</b>
            </button>
          ))}
        </section>
        <section id="report">
          {error ? (
            <p role="alert">{error}</p>
          ) : detail && detail.id === selected ? (
            <Report
              key={detail.id}
              item={detail}
              onFeedback={onFeedback}
              onDiscuss={onDiscuss}
              athlete={athlete}
              plan={plans.find(
                (p) => p.actual_id === detail.id && !p.match_ambiguous,
              )}
            />
          ) : (
            <p>Pobieranie szczegółów…</p>
          )}
        </section>
      </div>
    </>
  );
}

export default function Home() {
  const [dirty, setDirty] = useState(false);
  const [tab, setTab] = useState("today");
  const [workflowRev, setWorkflowRev] = useState(0);
  const [weeklyRequest, setWeeklyRequest] = useState<Handoff | null>(null);
  const [adjustmentRequest, setAdjustmentRequest] = useState<Handoff | null>(
    null,
  );
  const [reportSelection, setReportSelection] = useState("");
  const [demoProgress, setDemoProgress] = useState<DemoProgress>({
    season: false,
    weeks: [false, false],
    adjustment: false,
    chat: false,
  });
  function changed() {
    setWorkflowRev((v) => v + 1);
  }

  const [coachRequest, setCoachRequest] = useState<{
    text: string;
    serial: number;
  } | null>(null);
  const profileOpen = tab === "profile";
  function showProfile(open: boolean) {
    setTab(open ? "profile" : "today");
  }
  const samples = useRef(new Map<number, CalendarData>());
  const [profiles, setProfiles] = useState<Profile[]>([]),
    [id, setId] = useState(""),
    [start, setStart] = useState<Date | null>(null);
  const [note, setNote] = useState(""),
    [busy, setBusy] = useState(false),
    [version, refresh] = useState(0);
  const [signalRev, setSignalRev] = useState(0),
    [signals, setSignals] = useState<Signal[]>([]);
  useEffect(() => {
    let active = true;
    setSignals([]);
    if (id)
      api<{ signals: Signal[]; reviewed: boolean }>(
        "adjustment/signals?athlete_id=" + id,
      )
        .then((x) => {
          if (active) setSignals(x.reviewed ? [] : x.signals);
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [id, version, signalRev, tab]);
  useEffect(() => {
    setStart(monday());
    api<Profile[]>("dev/athletes")
      .then((rows) => {
        setProfiles(rows);
        setId(
          rows.find((p) => p.athlete_id === localStorage.getItem("profile"))
            ?.athlete_id || "",
        );
      })
      .catch(() => setNote("API jest niedostępne. Możesz obejrzeć przykład."));
  }, []);
  function choose(id: string) {
    if (dirty && !confirm("Odrzucić niezapisane zmiany profilu?")) return;
    setId(id);
    setCoachRequest(null);
    setWeeklyRequest(null);
    setAdjustmentRequest(null);
    setReportSelection("");
    setTab("today");
    localStorage.setItem("profile", id);
    setStart(monday());
    setNote("");
  }
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (dirty) {
      showProfile(true);
      setNote("Zapisz lub odrzuć zmiany profilu.");
      return;
    }
    const name = String(new FormData(e.currentTarget).get("name")).trim();
    if (!name) return;
    setBusy(true);
    try {
      const p = await api<Profile>("dev/athletes", "POST", {
        display_name: name,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      setProfiles([...profiles, p]);
      choose(p.athlete_id);
    } catch (e) {
      setNote(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function sync() {
    setBusy(true);
    setNote("Pobieram treningi z Intervals.icu…");
    try {
      const result = await api<{
        source_activities: number;
        canonical_sessions: number;
        merged_groups: number;
        quality?: { attempted: number; available: number };
      }>(
        "sync/intervals?athlete_id=" + id + "&days=30&include_quality=true",
        "POST",
      );
      refresh((v) => v + 1);
      setStart(monday());
      setNote(
        "Import zakończony: " +
          result.canonical_sessions +
          " sesji z " +
          result.source_activities +
          " zapisów. " +
          (result.quality
            ? "Analiza szczegółowa: " +
              result.quality.available +
              "/" +
              result.quality.attempted +
              " prób."
            : ""),
      );
      changed();
    } catch (e) {
      setNote(message(e));
      changed();
    } finally {
      setBusy(false);
    }
  }
  function openCoach(text?: string) {
    if (text) setCoachRequest({ text, serial: Date.now() });
    setTab("coach");
  }
  function discuss(item: Detail) {
    const day = new Date(item.start_at).toLocaleDateString("pl-PL");
    openCoach(
      "Oceń sesję z " +
        day +
        " (" +
        sport(item) +
        ", " +
        duration(item.duration_s) +
        "). Oddziel wykonanie bodźca od czasu i oceń, czy dalszy plan wymaga korekty.",
    );
  }
  function handoff(kind: "adjustment" | "weekly", text: string, week?: 0 | 1) {
    const request = { text, serial: Date.now(), week };
    if (kind === "weekly") setWeeklyRequest(request);
    else setAdjustmentRequest(request);
    setTab(kind);
  }
  function next(action: NextAction) {
    if (action.kind === "sync") {
      if (id && !busy) void sync();
      return;
    }
    if (action.kind === "report" && action.day && action.session_id) {
      const date = new Date(action.day + "T12:00:00");
      date.setHours(0, 0, 0, 0);
      setStart(shift(date, -((date.getDay() + 6) % 7)));
      setReportSelection(action.session_id);
      refresh((v) => v + 1);
      setTab("journal");
      return;
    }
    if (action.kind === "journal") {
      setStart(monday());
      setReportSelection("");
      setTab("journal");
      return;
    }
    if (action.kind === "weekly") {
      setWeeklyRequest({
        text: "",
        serial: Date.now(),
        week: action.week ?? 0,
      });
    }
    if (action.kind === "coach") {
      openCoach(
        "Oceń mój bieżący plan, ostatnie treningi, odczucia i aktualność danych. Wskaż najważniejszą decyzję albo zadaj jedno celne pytanie.",
      );
      return;
    }
    setTab(action.kind === "report" ? "journal" : action.kind);
  }
  return (
    <main>
      <header>
        <div className="logo">
          <i />
          Training Coach
        </div>
        <select
          aria-label="Profil"
          disabled={busy}
          value={id}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">Tryb demo</option>
          {profiles.map((p) => (
            <option key={p.athlete_id} value={p.athlete_id}>
              {p.display_name} · {p.athlete_id.slice(0, 5)}
            </option>
          ))}
        </select>
      </header>
      {!id && (
        <div className="welcome">
          <div>
            <strong>Dane przykładowe</strong>Wybierz profil lub utwórz własny.
          </div>
          <form onSubmit={create}>
            <input
              name="name"
              required
              maxLength={200}
              aria-label="Nazwa profilu"
              placeholder="Twoje imię"
            />
            <button disabled={busy || dirty}>Utwórz profil</button>
          </form>
        </div>
      )}
      <div className="views">
        <button aria-pressed={tab === "today"} onClick={() => setTab("today")}>
          Dzisiaj
        </button>
        <button
          aria-pressed={tab === "journal"}
          onClick={() => {
            if (tab === "weekly") refresh((v) => v + 1);
            setTab("journal");
          }}
        >
          Dziennik
        </button>
        <button aria-pressed={profileOpen} onClick={() => showProfile(true)}>
          Profil i pamięć
        </button>
        <button aria-pressed={tab === "coach"} onClick={() => setTab("coach")}>
          Trener
        </button>
        <button
          aria-pressed={tab === "season"}
          onClick={() => setTab("season")}
        >
          Sezon
        </button>
        <button
          aria-pressed={tab === "weekly"}
          onClick={() => setTab("weekly")}
        >
          Plan tygodnia
        </button>
        <button
          aria-pressed={tab === "adjustment"}
          onClick={() => setTab("adjustment")}
        >
          Korekta{signals.length > 0 && " · " + signals.length}
        </button>
        <button aria-pressed={tab === "tests"} onClick={() => setTab("tests")}>
          Testy i progres
        </button>
        <button
          aria-pressed={tab === "knowledge"}
          onClick={() => setTab("knowledge")}
        >
          Wiedza
        </button>
      </div>
      <WorkflowPanel
        key={"workflow" + id}
        athlete={id}
        visible={tab === "today"}
        revision={workflowRev}
        dirty={dirty}
        samples={samples.current}
        demoProgress={demoProgress}
        busy={busy}
        onAction={next}
        onRefresh={changed}
        note={note}
      />
      <Adjustment
        key={"adjustment" + id}
        athlete={id}
        dirty={dirty}
        visible={tab === "adjustment"}
        samples={samples.current}
        onChanged={(verdict) => {
          refresh((v) => v + 1);
          changed();
          if (!id)
            setDemoProgress((p) => ({
              ...p,
              adjustment: true,
              adjustmentVerdict: verdict,
            }));
        }}
        request={adjustmentRequest}
        revision={workflowRev}
        openWeek={(d) => {
          setStart(d);
          refresh((v) => v + 1);
          setTab("journal");
        }}
        openKnowledge={() => setTab("knowledge")}
      />
      <Knowledge visible={tab === "knowledge"} athlete={id} />
      <TestLab
        key={"tests" + id}
        athlete={id}
        visible={tab === "tests"}
        dirty={dirty}
        onChanged={() => {
          refresh((v) => v + 1);
          changed();
        }}
        coach={() => {
          setCoachRequest({
            text: TEST_REVIEW_QUESTION,
            serial: Date.now(),
          });
          setTab("coach");
        }}
      />
      <WeeklyPlanner
        key={"weekly" + id}
        athlete={id}
        dirty={dirty}
        visible={tab === "weekly"}
        samples={samples.current}
        onChanged={(week) => {
          refresh((v) => v + 1);
          changed();
          if (!id)
            setDemoProgress((p) => ({
              ...p,
              weeks: week === 0 ? [true, p.weeks[1]] : [p.weeks[0], true],
            }));
        }}
        request={weeklyRequest}
        revision={workflowRev}
        season={() => setTab("season")}
        profile={() => showProfile(true)}
        openWeek={(d) => {
          setStart(d);
          refresh((v) => v + 1);
          setTab("journal");
        }}
      />
      <Season
        key={"season" + id}
        athlete={id}
        visible={tab === "season"}
        dirty={dirty}
        profile={() => showProfile(true)}
        coach={() => setTab("coach")}
        onChanged={(accepted) => {
          changed();
          if (!id) setDemoProgress((p) => ({ ...p, season: accepted }));
        }}
      />
      <Chat
        key={"chat" + id}
        athlete={id}
        visible={tab === "coach"}
        dirty={dirty}
        openProfile={() => showProfile(true)}
        requestedQuestion={coachRequest}
        onHandoff={handoff}
        onChanged={() => {
          changed();
          if (!id) setDemoProgress((p) => ({ ...p, chat: true }));
        }}
      />
      <ProfilePanel
        samples={samples.current}
        onDirty={setDirty}
        onChanged={changed}
        key={id || "demo"}
        athlete={id}
        visible={profileOpen}
      />
      <div hidden={tab !== "journal"}>
        {start && (
          <>
            <nav>
              <div>
                <small>Twój tydzień</small>
                <h2>
                  {dateLabel(start)} – {dateLabel(shift(start, 6))}{" "}
                  {shift(start, 6).getFullYear()}
                </h2>
              </div>
              <div className="controls">
                <button
                  aria-label="Poprzedni tydzień"
                  onClick={() => setStart(shift(start, -7))}
                >
                  ‹
                </button>
                <button onClick={() => setStart(monday())}>Dzisiaj</button>
                <button
                  aria-label="Następny tydzień"

                  onClick={() => setStart(shift(start, 7))}
                >
                  ›
                </button>
              </div>
              {id && (
                <button className="primary" disabled={busy} onClick={sync}>
                  ↻ Importuj 30 dni
                </button>
              )}
            </nav>
            {note && <p role="status">{note}</p>}
            {signals.length > 0 && (
              <div className="coachAlert">
                <div>
                  <b>Trener ma {signals.length} sygnały do oceny</b>
                  <p>Sprawdź reakcję na trening i aktualność planu.</p>
                </div>
                <button onClick={() => setTab("adjustment")}>
                  Sprawdź korektę
                </button>
              </div>
            )}
            <Week
              onFeedback={() => {
                setSignalRev((v) => v + 1);
                changed();
              }}
              onChanged={changed}
              initialSelection={reportSelection}
              onDiscuss={discuss}
              samples={samples.current}
              key={id + start.toISOString() + version}
              start={start}
              athlete={id}
            />
          </>
        )}
      </div>
      <footer>
        Training Coach · Prywatny trener · Czas kalendarza według urządzenia
      </footer>
    </main>
  );
}
