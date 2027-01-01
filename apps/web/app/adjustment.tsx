import type { Handoff } from "./workflow";
import { useEffect, useState } from "react";
import { api, duration, monday } from "./journal";
import { CalendarData, Plan, sampleCalendar } from "./calendar";
import { Structure, Targets, targetText } from "./editor";
import { Sources, Source } from "./knowledge";
import foundation from "./knowledge-sample.json";

export type Signal = {
  kind: string;
  day: string;
  label: string;
  sport: string;
};
type Before = {
  index: number;
  demo_id?: string;
  day: string;
  name: string;
  sport: string;
  priority: string;
  seconds: number;
  notes?: string;
  targets?: Targets;
};
type Workout = {
  name: string;
  sport: string;
  priority: string;
  planned_duration_s: number;
  objective: string;
  notes: string;
  checkpoint: string;
  adjustment: string;
  reference_text: string;
  targets: Targets;
  workout_structure: Structure;
};
type Change = {
  index: number;
  action: "keep" | "replace" | "cancel";
  day: string;
  reason: string;
  before: Before;
  after: Workout | null;
};
type Decision = {
  verdict: string;
  rationale: string;
  follow_up: string;
  questions: string[];
  sources: Source[];
  changes: Change[];
  before_seconds: number;
  duration_incomplete?: boolean;
  after_seconds: number;
};
type Version = {
  id: string;
  state: string;
  proposal: Decision;
  needs_review: boolean;
};
type Data = {
  week: string;
  signals: Signal[];
  candidates: Before[];
  days: unknown;
  context: unknown;
  references: unknown;
  strategy_current: boolean;
  draft: Version | null;
  accepted: Version | null;
  model: string;
  enabled: boolean;
};
const iso = (d: Date) =>
  new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const date = (d: string) =>
  new Date(d + "T12:00:00").toLocaleDateString("pl-PL", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
const verdicts: Record<string, string> = {
  hold: "Utrzymaj plan",
  reduce: "Zmniejsz obciążenie",
  rebuild: "Skoryguj układ tygodnia",
};

function example(samples: Map<number, CalendarData>): Data {
  const start = monday(),
    today = iso(new Date());
  const cal = samples.get(+start) ?? sampleCalendar(start);
  const target = cal.plans.find(
    (p) =>
      p.sport === "cycling" &&
      !p.actual_id &&
      !!p.planned_duration_s &&
      iso(new Date(p.planned_start_at)) >= today &&
      !cal.sessions.some(
        (s) => iso(new Date(s.start_at)) === iso(new Date(p.planned_start_at)),
      ),
  );
  const day = target ? iso(new Date(target.planned_start_at)) : today;
  const signals = [
    {
      kind: "rpe",
      day: iso(start),
      label: "RPE 6 przy celu 3–4 · jazda tlenowa",
      sport: "cycling",
    },
    {
      kind: "legs",
      day: iso(start),
      label: "Zmęczenie nóg 4/5",
      sport: "cycling",
    },
  ];
  const before: Before = {
    index: 0,
    demo_id: target?.id,
    day,
    name: target?.name ?? "",
    sport: target?.sport ?? "cycling",
    priority: target?.priority ?? "SUPPORT",
    seconds: target?.planned_duration_s ?? 0,
  };
  const after: Workout = {
    name: "Spokojna jazda",
    sport: "cycling",
    priority: "SUPPORT",
    planned_duration_s: Math.min(3600, before.seconds),
    objective: "Sprawdzenie reakcji po redukcji obciążenia",
    notes: "Wysiłek lekki, bez zwiększania mocy.",
    checkpoint: "RPE i stan nóg",
    adjustment: "Skróć przy utrzymującym się zmęczeniu.",
    reference_text: "",
    targets: { rpe: { min: 2, max: 3 } },
    workout_structure: {
      type: "steady",
      editor: "coach-v3",
      flexible_time: true,
      environment: "indoor",
    },
  };
  return {
    week: iso(start),
    signals,
    candidates: target ? [before] : [],
    days: [],
    context: {},
    references: {},
    strategy_current: true,
    enabled: false,
    model: "Demo",
    accepted: null,
    draft: {
      id: "example-adjustment",
      state: "draft",
      needs_review: false,
      proposal: {
        verdict: target ? "reduce" : "hold",
        rationale: target
          ? "W przykładzie sygnały wskazują na podwyższony koszt odczuwalny. Zmniejszamy istniejący bodziec i sprawdzamy reakcję po odpoczynku."
          : "W tym tygodniu nie ma już wolnej jednostki do korekty. Nie dodajemy zaległych obciążeń.",
        follow_up:
          "Po kolejnej jeździe wróć z RPE i opisem nóg. W razie pogorszenia pomiń mocny bodziec.",
        questions: [
          "Czy trudniejszy wysiłek zbiegł się ze słabym snem lub zmianą warunków?",
        ],
        sources: foundation.filter((s) => s.id === "load-ioc"),
        changes: target
          ? [
              {
                index: 0,
                action: "replace",
                day,
                reason: "Ograniczenie kumulacji zmęczenia",
                before,
                after,
              },
            ]
          : [],
        before_seconds: before.seconds,
        after_seconds: target ? after.planned_duration_s : 0,
      },
    },
  };
}
export function Adjustment({
  athlete,
  visible,
  dirty,
  samples,
  onChanged,
  openWeek,
  openKnowledge,
  request,
  revision,
}: {
  athlete: string;
  visible: boolean;
  dirty: boolean;
  samples: Map<number, CalendarData>;
  onChanged: (verdict?: string) => void;
  openWeek: (d: Date) => void;
  openKnowledge: () => void;
  request?: Handoff | null;
  revision?: number;
}) {
  const [data, setData] = useState<Data | null>(null),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [remarks, setRemarks] = useState(""),
    [share, setShare] = useState(false),
    [heat, setHeat] = useState(false),
    [rev, setRev] = useState(0);
  useEffect(() => {
    if (!request?.text) return;
    setRemarks((old) => old || request.text);
    setShare(false);
  }, [request]);
  const url = "adjustment?athlete_id=" + athlete;
  useEffect(() => {
    if (!visible) return;
    let active = true;
    setErr("");
    if (!athlete) {
      setData((old) => old ?? example(samples));
      return;
    }
    setData(null);
    api<Data>(url)
      .then((x) => {
        if (active) setData(x);
      })
      .catch(() => {
        if (active) setErr("Nie udało się pobrać danych.");
      });
    return () => {
      active = false;
    };
  }, [visible, url, rev, revision]);
  const draft = data?.draft,
    current = draft ?? data?.accepted,
    proposal = current?.proposal;
  async function act(action: "generate" | "accept" | "reject") {
    if (!data) return;
    setBusy(true);
    setErr("");
    try {
      if (!athlete) {
        if (action === "generate")
          setData({ ...example(samples), accepted: data.accepted });
        else if (action === "reject") setData({ ...data, draft: null });
        else if (draft) {
          const start = monday(),
            cal = samples.get(+start) ?? sampleCalendar(start);
          const changes = draft.proposal.changes.filter((c) => c.after);
          for (const change of changes) {
            const original = cal.plans.find(
              (p) => p.id === change.before.demo_id,
            );
            if (
              !original ||
              original.actual_id ||
              original.name !== change.before.name ||
              original.planned_duration_s !== change.before.seconds
            )
              throw Error("409");
          }
          const replaced = new Set(changes.map((c) => c.before.demo_id));
          const added = changes.map((c): Plan => ({
            id: c.before.demo_id!,
            planned_start_at: new Date(c.day + "T12:00:00").toISOString(),
            name: c.after!.name,
            sport: c.after!.sport,
            priority: c.after!.priority,
            planned_duration_s: c.after!.planned_duration_s,
            notes: c.after!.notes,
            targets: c.after!.targets,
            workout_structure: c.after!.workout_structure,
            actual_id: null,
            actual_s: null,
            actual_start: null,
          }));
          samples.set(+start, {
            ...cal,
            plans: [...cal.plans.filter((p) => !replaced.has(p.id)), ...added],
          });
          setData({
            ...data,
            draft: null,
            accepted: { ...draft, state: "accepted" },
          });
        }
      } else {
        if (action === "generate")
          await api(url, "POST", {
            share_context: share,
            remarks,
            heat_ready: heat,
          });
        else
          await api(
            "adjustment/" + draft!.id + "?athlete_id=" + athlete,
            "PATCH",
            { action },
          );
        setData(await api<Data>(url));
      }
      if (action === "accept") onChanged(draft?.proposal.verdict);
      setShare(false);
      setHeat(false);
      setRemarks("");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      setErr(
        msg.includes("409")
          ? "Dane zmieniły się. Odśwież i przygotuj nową korektę."
          : msg.includes("502")
            ? "Model zwrócił niepoprawną propozycję. Spróbuj ponownie."
            : "Operacja niepotwierdzona. Odśwież dane.",
      );
    } finally {
      setBusy(false);
    }
  }
  return !visible ? null : (
    <div className="season adjustment">
      {!athlete && (
        <p className="demoNotice">
          Scenariusz demonstracyjny · fikcyjny raport i proponowana zmiana; nie
          jest to analiza Twoich treningów.
        </p>
      )}
      <div className="seasonTop">
        <div>
          <small>Adaptacyjne prowadzenie</small>
          <h2>Korekta tygodnia</h2>
        </div>
        <button disabled={busy} onClick={() => setRev((v) => v + 1)}>
          Odśwież dane
        </button>
      </div>
      {err && <p role="alert">{err}</p>}
      {!data ? (
        <section>
          {err ? "Odśwież dane." : "Analizuję dostępne informacje…"}
        </section>
      ) : (
        <>
          <section className="hero">
            <div>
              <small>Ostatnie 7 dni · sygnały do omówienia</small>
              <h2>
                {data.signals.length
                  ? data.signals.length + " sygnałów"
                  : "Brak wykrytych odchyleń"}
              </h2>
              <p>
                Reakcja na obciążenie, czas i raporty. Brak sygnału nie
                potwierdza pełnej gotowości.
              </p>
            </div>
            <div>
              <small>Pozostałe jednostki do oceny</small>
              <h2>{data.candidates.length}</h2>
              <p>Wykonane i zewnętrzne wpisy są chronione.</p>
            </div>
          </section>
          <div className="seasonGrid">
            <div>
              <section>
                <h2>Co zwraca uwagę trenera?</h2>
                {data.signals.length ? (
                  data.signals.map((s, i) => (
                    <div className="existingWorkout" key={i}>
                      <small>
                        {date(s.day)} · {s.sport}
                      </small>
                      <div>{s.label}</div>
                    </div>
                  ))
                ) : (
                  <p>
                    Nie wykryto znanych odchyleń czasu, RPE lub wysokiego
                    zmęczenia nóg.
                  </p>
                )}
              </section>
              {proposal && (
                <section>
                  <small>
                    {draft ? "Propozycja trenera" : "Decyzja zatwierdzona"}
                  </small>
                  <h2>{verdicts[proposal.verdict]}</h2>
                  <p>{proposal.rationale}</p>
                  {proposal.duration_incomplete && (
                    <p>Niepełne dane o czasie. Podano sumę znanych wartości.</p>
                  )}
                  <div className="metrics">
                    <div>
                      Przed<strong>{duration(proposal.before_seconds)}</strong>
                    </div>
                    <div>
                      Po korekcie
                      <strong>{duration(proposal.after_seconds)}</strong>
                    </div>
                  </div>
                  {proposal.changes.map((c) => (
                    <article key={c.index} className="proposedWorkout">
                      <small>
                        {date(c.before.day)} ·{" "}
                        {c.action === "keep"
                          ? "Zachowaj"
                          : c.action === "cancel"
                            ? "Usuń z planu"
                            : "Zmień jednostkę"}
                      </small>
                      <h3>
                        {c.before.name} · {duration(c.before.seconds)}
                      </h3>
                      {c.after && (
                        <>
                          <p>
                            <strong>
                              {c.after.name} ·{" "}
                              {duration(c.after.planned_duration_s)}
                            </strong>
                            {c.before.day !== c.day && " · " + date(c.day)}
                          </p>
                          <p>
                            {targetText(c.after.targets)}{" "}
                            {c.after.reference_text}
                          </p>
                          {c.after.workout_structure.heat && (
                            <p className="heatTag">
                              HEAT · {c.after.workout_structure.heat.minutes}{" "}
                              min
                            </p>
                          )}
                          <details>
                            <summary>Założenia</summary>
                            <p>{c.after.objective}</p>
                            <p>{c.after.notes}</p>
                            <p>{c.after.checkpoint}</p>
                          </details>
                        </>
                      )}
                      <p>{c.reason}</p>
                    </article>
                  ))}
                  <div className="checkpoint">
                    <b>Co sprawdzimy dalej?</b>
                    <p>{proposal.follow_up}</p>
                  </div>
                  {proposal.questions.map((q, i) => (
                    <p key={i}>• {q}</p>
                  ))}
                  <Sources sources={proposal.sources} />
                  {draft ? (
                    <>
                      <p>
                        Akceptacja zastosuje wszystkie powyższe zmiany
                        jednocześnie.
                      </p>
                      {draft.needs_review && (
                        <p role="alert">Szkic jest nieaktualny.</p>
                      )}
                      <div className="controls">
                        <button
                          className="primary"
                          disabled={busy || dirty || draft.needs_review}
                          onClick={() => act("accept")}
                        >
                          Zatwierdź korektę
                        </button>
                        <button disabled={busy} onClick={() => act("reject")}>
                          Odrzuć
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      className="primary"
                      onClick={() =>
                        openWeek(new Date(data.week + "T00:00:00"))
                      }
                    >
                      Przejdź do kalendarza
                    </button>
                  )}
                </section>
              )}
              {!proposal && (
                <section>
                  <h2>Jednostki, które można skorygować</h2>
                  {data.candidates.map((c) => (
                    <p key={c.index}>
                      {date(c.day)} · {c.name} · {duration(c.seconds)}
                    </p>
                  ))}
                  {!data.candidates.length && (
                    <p>
                      Możesz poprosić trenera o ocenę sygnałów nawet bez
                      pozostałych jednostek.
                    </p>
                  )}
                </section>
              )}
            </div>
            <div>
              <section>
                <h2>Poproś o decyzję</h2>
                {!data.strategy_current && (
                  <p>
                    Strategia wymaga przeglądu. Możliwe jest ograniczenie
                    obciążenia.
                  </p>
                )}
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
                  Jak się dziś czujesz? Co się zmieniło?
                  <textarea
                    rows={4}
                    maxLength={1500}
                    disabled={!athlete || busy}
                    value={remarks}
                    onChange={(e) => setRemarks(e.target.value)}
                    placeholder="Np. brak dynamiki, słaby sen, wyjazd…"
                  />
                </label>
                {athlete && (
                  <>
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
                            candidates: data.candidates,
                            signals: data.signals,
                            references: data.references,
                            remarks,
                            previous_draft: draft?.proposal,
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
                      Wyślij dane i uwagi do płatnego API OpenAI.
                    </label>
                    {!data.enabled && (
                      <p>Uzupełnij klucz OpenAI na serwerze.</p>
                    )}
                  </>
                )}
                <button
                  className="primary"
                  disabled={
                    busy || dirty || (!!athlete && (!share || !data.enabled))
                  }
                  onClick={() => act("generate")}
                >
                  {busy
                    ? "Trwa analiza…"
                    : draft
                      ? "Przelicz decyzję"
                      : "Oceń i zaproponuj korektę"}
                </button>
              </section>
              <section>
                <h2>Wiedza trenera</h2>
                <p>
                  Decyzja wykorzystuje sprawdzone opracowania i aktualny katalog
                  nowych badań. Samo odchylenie nie wymusza zmiany.
                </p>
                <button onClick={openKnowledge}>Zobacz źródła</button>
              </section>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
