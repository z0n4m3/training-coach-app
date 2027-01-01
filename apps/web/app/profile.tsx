import { useEffect, useState, FormEvent } from "react";
import { sampleCalendar, CalendarData } from "./calendar";
import { api, duration, message, monday, shift } from "./journal";
type Aim = {
  name: string;
  day: string | null;
  priority: string;
  target: string;
};
export type Note = {
  category: string;
  text: string;
  since: string;
  until: string | null;
};
type Prefs = {
  years: number | null;
  weight_kg: number | null;
  minutes: (number | null)[];
  aims: Aim[];
  notes: Note[];
  power_references?: Record<
    string,
    { device: string; discipline: string | null }
  >;
};
type Context = {
  schedule: { day: string; seconds: number; missing: number }[];
  revision: number;
  updated: string | null;
  today: string;
  timezone: string;
  preferences: Prefs;
  events: (Aim & { distance_km?: number; target_time_s?: number })[];
  zones: {
    sport: string;
    discipline: string | null;
    environment: string;
    device: string | null;
    ftp_w: number | null;
    hr: number | null;
    since: string;
    source: string;
  }[];
  history: {
    count: number;
    known: number;
    seconds: number | null;
    report_count: number;
    reports: {
      day: string;
      sport: string;
      rpe: number | null;
      legs: number | null;
      comment: string | null;
    }[];
  };
};
const days = ["Pon", "Wt", "Śr", "Czw", "Pt", "Sob", "Niedz"];
const categories: Record<string, string> = {
  constraint: "Ograniczenie",
  preference: "Preferencja",
  observation: "Obserwacja",
};
function date(d: string) {
  return new Date(d + "T12:00:00").toLocaleDateString("pl-PL", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
function state(n: Note, today: string) {
  return n.since > today
    ? "Przyszła"
    : n.until && n.until < today
      ? "Archiwalna"
      : "Aktywna";
}
function example(): Context {
  const now = new Date();
  const today = new Date(+now - now.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
  return {
    schedule: [],
    revision: 0,
    updated: null,
    today,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    preferences: {
      years: 18,
      weight_kg: null,
      minutes: [0, 90, 90, 0, 90, 240, 180],
      aims: [
        {
          name: "Ultra 900 km",
          day: null,
          priority: "A",
          target: "Walka o rekord trasy",
        },
        {
          name: "Maraton gravelowy",
          day: null,
          priority: "B",
          target: "Poniżej 32 h brutto",
        },
      ],
      notes: [
        {
          category: "preference",
          since: today,
          until: null,
          text: "Dłuższe jazdy planuj od piątku do niedzieli.",
        },
        {
          category: "observation",
          since: today,
          until: null,
          text: "Po dłuższych jazdach sprawdzaj, jak zmienia się RPE.",
        },
      ],
    },
    events: [],
    zones: [
      {
        sport: "cycling",
        discipline: null,
        environment: "indoor",
        device: "Trenażer",
        ftp_w: 230,
        hr: null,
        since: today,
        source: "demo",
      },
      {
        sport: "cycling",
        discipline: null,
        environment: "outdoor",
        device: "Miernik w korbie",
        ftp_w: 250,
        hr: 175,
        since: today,
        source: "demo",
      },
    ],
    history: {
      count: 14,
      known: 14,
      seconds: 112500,
      report_count: 9,
      reports: [
        {
          day: today,
          sport: "Ride",
          rpe: 7,
          legs: 4,
          comment: "Ostatnie powtórzenie kosztowało najwięcej.",
        },
      ],
    },
  };
}
function Evidence({ data }: { data: Context }) {
  const { history: h } = data;
  return (
    <>
      <section>
        <small>Z dziennika · ostatnie 28 dni</small>
        <h2>Wykonane treningi</h2>
        <div className="metrics">
          <div>
            Sesje<strong>{h.count}</strong>
          </div>
          <div>
            Łącznie<strong>{duration(h.seconds)}</strong>
          </div>
          <div>
            Raporty<strong>{h.report_count}</strong>
          </div>
        </div>
        {h.known < h.count && (
          <p>
            Czas dostępny dla {h.known} z {h.count} sesji.
          </p>
        )}
        <p>Brak zapisu nie oznacza dnia wolnego.</p>
        {h.reports.length > 0 && <h3>Ostatnie raporty</h3>}
        {h.reports.map((r, i) => (
          <div className="record" key={i}>
            <strong>
              {date(r.day)} · {r.sport}
            </strong>
            <p>
              RPE {r.rpe ?? "—"} · Zmęczenie nóg {r.legs ?? "—"}/5
            </p>
            {r.comment && <p>{r.comment}</p>}
          </div>
        ))}
      </section>
      <section>
        <small>Z profili wydolnościowych</small>
        <h2>Progi i źródła pomiaru</h2>
        {!data.zones.length && (
          <p>
            Brak aktywnych zestawów stref. Aplikacja nie zakłada wspólnego FTP
            dla trenażera i jazdy na zewnątrz.
          </p>
        )}
        {data.zones.map((z, i) => (
          <div key={i} className="record">
            <strong>
              {[
                z.sport === "cycling" ? "Kolarstwo" : z.sport,
                z.discipline,
                z.environment,
                z.device,
              ]
                .filter(Boolean)
                .join(" · ")}
            </strong>
            <p>
              FTP {z.ftp_w == null ? "—" : z.ftp_w + " W"} · Tętno progowe{" "}
              {z.hr == null ? "—" : z.hr + " bpm"}
            </p>
            <p>
              Od {date(z.since)} · {z.source}
            </p>
          </div>
        ))}
      </section>
    </>
  );
}
function demoSchedule(samples: Map<number, CalendarData>, today: string) {
  const first = monday();
  const result = new Map<string, Context["schedule"][number]>();
  for (const n of [0, 7, 14]) {
    const start = shift(first, n);
    const plans =
      samples.get(+start)?.plans ??
      (n === 0 ? sampleCalendar(start).plans : []);
    for (const p of plans) {
      const t = new Date(p.planned_start_at);
      const day = new Date(+t - t.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 10);
      if (
        day < today ||
        +t >= +shift(new Date(today + "T00:00:00"), 14) ||
        p.actual_id ||
        ["skipped", "replacement"].includes(p.workout_structure?.outcome || "")
      )
        continue;
      const item = result.get(day) || { day, seconds: 0, missing: 0 };
      item.seconds += p.planned_duration_s || 0;
      if (p.planned_duration_s == null) item.missing++;
      result.set(day, item);
    }
  }
  return [...result.values()];
}
let demoProfile: Context | undefined;
export function demoContext() {
  if (!demoProfile) demoProfile = example();
  return demoProfile;
}
export function rememberDemo(note: Note) {
  const ctx = demoContext();
  if (
    !ctx.preferences.notes.some(
      (n) =>
        n.text === note.text &&
        n.since === note.since &&
        n.until === note.until,
    )
  ) {
    demoProfile = {
      ...ctx,
      updated: new Date().toISOString(),
      revision: ctx.revision + 1,
      preferences: {
        ...ctx.preferences,
        notes: [...ctx.preferences.notes, note],
      },
    };
  }
}
export function ProfilePanel({
  athlete,
  visible,
  samples,
  onDirty,
  onChanged,
}: {
  samples: Map<number, CalendarData>;
  onDirty: (value: boolean) => void;
  onChanged: () => void;
  athlete: string;
  visible: boolean;
}) {
  const [data, setData] = useState<Context | null>(null),
    [draft, setDraft] = useState<Prefs | null>(null);
  const [status, setStatus] = useState(""),
    [busy, setBusy] = useState(false),
    [reload, retry] = useState(0);
  const dirty = !!draft && draft !== data?.preferences;
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => {
    if (!visible || dirty || busy) return;
    let alive = true;
    const load = async () => {
      const result = athlete
        ? await api<Context>("coaching?athlete_id=" + athlete)
        : demoContext();
      if (alive) {
        setData(result);
        setDraft(result.preferences);
        setStatus((prev) => (prev === "Profil zapisany." ? prev : ""));
      }
    };
    load().catch((e) => {
      if (alive) setStatus(message(e));
    });
    return () => {
      alive = false;
    };
  }, [athlete, visible, reload, dirty]);
  useEffect(() => {
    if (!dirty) return;
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  if (!visible) return null;
  if (!data || !draft)
    return (
      <section>
        {status || "Pobieranie profilu…"}{" "}
        {status && <button onClick={() => retry((v) => v + 1)}>Ponów</button>}
      </section>
    );
  const d = draft,
    ctx = data;
  function change(fields: Partial<Prefs>) {
    setDraft({ ...d, ...fields });
    setStatus("");
  }
  function aim(i: number, fields: Partial<Aim>) {
    change({ aims: d.aims.map((v, j) => (i === j ? { ...v, ...fields } : v)) });
  }
  function note(i: number, fields: Partial<Note>) {
    change({
      notes: d.notes.map((v, j) => (i === j ? { ...v, ...fields } : v)),
    });
  }
  const capacity = d.minutes.reduce<number>((sum, v) => sum + (v ?? 0), 0);
  const missing = d.minutes.filter((v) => v === null).length;
  const active = d.notes.filter((n) => state(n, ctx.today) === "Aktywna");
  const schedule = athlete ? ctx.schedule : demoSchedule(samples, ctx.today);
  const conflicts = schedule.flatMap((item) => {
    const limit =
      d.minutes[(new Date(item.day + "T12:00:00").getDay() + 6) % 7];
    const reason =
      limit == null
        ? "Nie podano dostępności."
        : item.seconds > limit * 60
          ? "Plan przekracza dostępność o " +
            Math.ceil(item.seconds / 60 - limit) +
            " min."
          : item.missing
            ? "Brakuje czasu trwania sesji."
            : "";
    return reason ? [{ ...item, reason }] : [];
  });
  const goals = [...ctx.events, ...d.aims]
    .filter((a) => !a.day || a.day >= ctx.today)
    .sort(
      (a, b) =>
        a.priority.localeCompare(b.priority) ||
        (a.day || "9999").localeCompare(b.day || "9999"),
    );
  const focus = goals[0];
  const question = !focus
    ? "Jaki wynik lub start ma wyznaczać kierunek przygotowań?"
    : !focus.day
      ? "Kiedy wypada główny cel? Bez daty trudno rozłożyć przygotowania w czasie."
      : missing
        ? "W które dni możesz trenować? Uzupełnij dostępność, zanim ustalimy objętość."
        : !capacity
          ? "W tym układzie tygodnia nie ma czasu na trening. Sprawdź dostępność."
          : !ctx.history.count
            ? "Brakuje historii treningowej do oceny obciążenia. Zaimportuj ostatnie sesje."
            : "Przed ustaleniem obciążenia uwzględnij wykonane sesje i aktualne ograniczenia.";
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (
      d.aims.some((a) => !a.name.trim()) ||
      d.notes.some((n) => !n.text.trim())
    ) {
      setStatus("Uzupełnij lub usuń puste wpisy.");
      return;
    }
    setBusy(true);
    try {
      const result = athlete
        ? await api<Context>("coaching?athlete_id=" + athlete, "PUT", {
            revision: ctx.revision,
            preferences: d,
          })
        : {
            ...ctx,
            preferences: d,
            updated: new Date().toISOString(),
            revision: ctx.revision + 1,
          };
      if (!athlete) demoProfile = result;
      onChanged();
      setData(result);
      setDraft(result.preferences);
      setStatus(
        athlete ? "Profil zapisany." : "Zapisano w demo do odświeżenia strony.",
      );
    } catch (e) {
      const msg = message(e);
      setStatus(
        msg.includes("409")
          ? "Profil zmieniono w innym oknie. Skopiuj swoje poprawki i odczytaj aktualną wersję."
          : msg,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="profile" onSubmit={submit}>
      <div className="hero">
        <div>
          <small>
            Główny cel ·{" "}
            {dirty
              ? "podgląd zmian"
              : athlete
                ? "profil zawodnika"
                : "przykład"}
          </small>
          <h2>{focus?.name || "Ustal kierunek"}</h2>
          <p>
            {focus?.target} {focus?.day && " · " + date(focus.day)}
          </p>
        </div>
        <div>
          <strong>{question}</strong>
          <p>
            {active.length} aktywnych wpisów · {ctx.timezone}
          </p>
        </div>
      </div>
      <div className="profileGrid">
        <fieldset disabled={busy}>
          <section>
            <small>Deklaracje zawodnika</small>
            <h2>Cele sportowe</h2>
            <p>
              A — najważniejszy, B — istotny, C — pomocniczy. Możesz zostawić
              datę otwartą.
            </p>
            {ctx.events.map((a, i) => (
              <div className="record" key={i}>
                <small>Z planu sezonu</small>
                <strong>
                  {a.priority} · {a.name}
                </strong>
                <p>
                  {a.day && date(a.day)}{" "}
                  {a.distance_km && " · " + a.distance_km + " km"}{" "}
                  {a.target_time_s && " · " + duration(a.target_time_s)}
                </p>
                <p>{a.target}</p>
              </div>
            ))}
            {d.aims.map((a, i) => (
              <div className="record" key={i}>
                <label>
                  Cel {i + 1}
                  <input
                    required
                    maxLength={160}
                    value={a.name}
                    placeholder="Start lub wynik"
                    onChange={(e) => aim(i, { name: e.target.value })}
                  />
                </label>
                <div className="pair">
                  <label>
                    Data
                    <input
                      type="date"
                      value={a.day || ""}
                      onChange={(e) => aim(i, { day: e.target.value || null })}
                    />
                  </label>
                  <label>
                    Priorytet
                    <select
                      value={a.priority}
                      onChange={(e) => aim(i, { priority: e.target.value })}
                    >
                      {["A", "B", "C"].map((s) => (
                        <option key={s}>{s}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <label>
                  Po czym poznasz sukces?
                  <input
                    maxLength={400}
                    value={a.target}
                    onChange={(e) => aim(i, { target: e.target.value })}
                  />
                </label>
                <button
                  type="button"
                  className="quiet"
                  onClick={() =>
                    change({ aims: d.aims.filter((_, j) => i !== j) })
                  }
                >
                  Usuń cel
                </button>
              </div>
            ))}
            <button
              type="button"
              disabled={d.aims.length >= 30}
              onClick={() =>
                change({
                  aims: [
                    ...d.aims,
                    {
                      name: "",
                      target: "",
                      day: null,
                      priority: d.aims.length ? "B" : "A",
                    },
                  ],
                })
              }
            >
              + Dodaj cel
            </button>
          </section>
          <section>
            <small>Typowy tydzień</small>
            <h2>Dostępność</h2>
            <p>
              Minuty na trening. Zero oznacza dzień wolny, puste pole oznacza
              brak informacji.
            </p>
            <div className="minuteGrid">
              {days.map((day, i) => (
                <label key={day}>
                  {day}
                  <input
                    type="number"
                    min={0}
                    max={1440}
                    placeholder="—"
                    value={d.minutes[i] ?? ""}
                    onChange={(e) =>
                      change({
                        minutes: d.minutes.map((v, j) =>
                          i === j
                            ? e.target.value === ""
                              ? null
                              : Number(e.target.value)
                            : v,
                        ),
                      })
                    }
                  />
                </label>
              ))}
            </div>
            <p>
              <b>{missing === 7 ? "Brak danych" : duration(capacity * 60)}</b> ·{" "}
              {missing
                ? "Nieuzupełnione dni: " + missing
                : "Dostępny czas, bez zalecenia objętości."}
            </p>
            <div className="pair">
              <label>
                Staż w latach
                <input
                  type="number"
                  min={0}
                  max={110}
                  value={d.years ?? ""}
                  onChange={(e) =>
                    change({
                      years: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                />
              </label>
              <label>
                Masa ciała w kg
                <input
                  type="number"
                  step="0.1"
                  min={0.1}
                  max={500}
                  value={d.weight_kg ?? ""}
                  onChange={(e) =>
                    change({
                      weight_kg: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                />
              </label>
            </div>
          </section>
          <section>
            <h2>Miernik odniesienia do planowania</h2>
            <p>
              Jeśli masz kilka profili FTP w jednym środowisku, wybierz ten,
              według którego trener ma planować. Nie przeliczamy mocy z innego
              miernika.
            </p>
            {["indoor", "outdoor"].map((env) => {
              const options = ctx.zones.filter(
                (z) =>
                  z.sport === "cycling" &&
                  z.environment === env &&
                  z.device &&
                  z.ftp_w != null,
              );
              const selected = d.power_references?.[env];
              const key = (z: {
                device: string | null;
                discipline: string | null;
              }) => JSON.stringify([z.device, z.discipline]);
              return (
                <label key={env}>
                  {env === "indoor" ? "Indoor" : "Outdoor"}
                  <select
                    value={selected ? key(selected) : ""}
                    onChange={(e) => {
                      const next = { ...(d.power_references || {}) };
                      const v = options.find((z) => key(z) === e.target.value);
                      if (v && v.device)
                        next[env] = {
                          device: v.device,
                          discipline: v.discipline,
                        };
                      else delete next[env];
                      change({ power_references: next });
                    }}
                  >
                    <option value="">
                      Automatycznie tylko gdy jednoznaczny
                    </option>
                    {options.map((z) => (
                      <option key={key(z)} value={key(z)}>
                        {z.device} · {z.discipline || "ogólny"} · {z.ftp_w} W
                      </option>
                    ))}
                    {selected &&
                      !options.some((z) => key(z) === key(selected)) && (
                        <option value={key(selected)} disabled>
                          Nieaktualne odniesienie – wybierz ponownie
                        </option>
                      )}
                  </select>
                </label>
              );
            })}
          </section>
          <section>
            <small>Pamięć trenera</small>
            <h2>Co uwzględniać?</h2>
            <p>
              Dodaj stałą preferencję lub czasowe ograniczenie. Po upływie
              terminu wpis pozostanie w archiwum.
            </p>
            {d.notes.map((n, i) => (
              <div className="record" key={i}>
                <small>{state(n, ctx.today)}</small>
                <label>
                  Rodzaj
                  <select
                    value={n.category}
                    onChange={(e) => note(i, { category: e.target.value })}
                  >
                    {Object.entries(categories).map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Treść wpisu
                  <textarea
                    required
                    maxLength={1000}
                    value={n.text}
                    onChange={(e) => note(i, { text: e.target.value })}
                  />
                </label>
                <div className="pair">
                  <label>
                    Od
                    <input
                      type="date"
                      required
                      value={n.since}
                      onChange={(e) => note(i, { since: e.target.value })}
                    />
                  </label>
                  <label>
                    Do włącznie
                    <input
                      type="date"
                      min={n.since}
                      value={n.until || ""}
                      onChange={(e) =>
                        note(i, { until: e.target.value || null })
                      }
                    />
                  </label>
                </div>
                <button
                  type="button"
                  className="quiet"
                  onClick={() =>
                    change({ notes: d.notes.filter((_, j) => i !== j) })
                  }
                >
                  Usuń wpis
                </button>
              </div>
            ))}
            <button
              type="button"
              disabled={d.notes.length >= 200}
              onClick={() =>
                change({
                  notes: [
                    ...d.notes,
                    {
                      category: "constraint",
                      text: "",
                      since: ctx.today,
                      until: null,
                    },
                  ],
                })
              }
            >
              + Dodaj wpis
            </button>
          </section>
        </fieldset>
        <div>
          <section>
            <small>Najbliższe 14 dni</small>
            <h2>Plan a dostępność</h2>
            {!schedule.length ? (
              <p>Brak oczekujących treningów.</p>
            ) : !conflicts.length ? (
              <p>Plan mieści się w podanej dostępności.</p>
            ) : (
              conflicts.map((c) => (
                <div key={c.day} className="record">
                  <strong>
                    {date(c.day)} · {c.missing ? "co najmniej " : ""}
                    {duration(c.seconds)}
                  </strong>
                  <p>{c.reason}</p>
                </div>
              ))
            )}
            <p>
              Porównanie z typowym tygodniem. Wpisy tekstowe nie zmieniają
              limitów.
            </p>
          </section>
          <Evidence data={ctx} />
          <section>
            <small>Aktualne ustalenia</small>
            <h2>Do uwzględnienia</h2>
            {active.length ? (
              active.map((n, i) => (
                <div className="record" key={i}>
                  <strong>{categories[n.category]}</strong>
                  <p>{n.text}</p>
                  {n.until && <p>Do {date(n.until)}</p>}
                </div>
              ))
            ) : (
              <p>Brak aktywnych wpisów.</p>
            )}
            <p>Profil nie zmienia automatycznie planu ani progów.</p>
          </section>
        </div>
      </div>
      <div className={dirty ? "savebar" : "savebar saved"}>
        <p role="status">
          {status ||
            (dirty
              ? "Niezapisane zmiany"
              : ctx.updated
                ? "Ostatnia zmiana " +
                  new Date(ctx.updated).toLocaleString("pl-PL")
                : "")}
        </p>
        {dirty && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setDraft(ctx.preferences);
              setStatus("");
              retry((v) => v + 1);
            }}
          >
            Odrzuć zmiany
          </button>
        )}
        <button disabled={busy || !dirty} className="primary">
          {busy ? "Zapisywanie…" : "Zapisz profil"}
        </button>
      </div>
    </form>
  );
}
