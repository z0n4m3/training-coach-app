import { useEffect, useState } from "react";
import { api, shift, duration } from "./journal";

type Goal = {
  name: string;
  day: string;
  priority: string;
  target?: string;
  goal_text?: string;
  distance_km?: number;
  target_time_s?: number;
};
type Proposal = {
  approach: string;
  reasoning: string;
  limitations: string[];
  questions: string[];
  assessments: {
    index: number;
    verdict: string;
    demands: string;
    reason: string;
  }[];
  blocks: {
    name: string;
    start: string;
    end: string;
    objective: string;
    checkpoint: string;
  }[];
  tests: { day: string; name: string; protocol: string; decision: string }[];
  testing_reason: string;
};
type Version = {
  id: string;
  state: string;
  model: string;
  goals: Goal[];
  proposal: Proposal;
  needs_review: boolean;
};
type Data = {
  versions: Version[];
  enabled: boolean;
  model: string;
  goals: Goal[];
  blockers: string[];
  context: Record<string, unknown>;
};
const labels: Record<string, string> = {
  unknown: "Za mało danych",
  ambitious: "Ambitny",
  plausible: "Realny",
  unlikely: "Mało prawdopodobny",
};
function date(day: string) {
  return new Date(day + "T12:00:00").toLocaleDateString("pl-PL", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
function demo(): Data {
  const now = new Date();
  const day = (offset: number) => {
    const d = shift(now, offset);
    return new Date(+d - d.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 10);
  };
  const goals = [
    {
      name: "Gravel 200",
      priority: "B",
      day: day(55),
      target: "Próba tempa i sprzętu",
    },
    {
      name: "Ultra 900",
      priority: "A",
      day: day(111),
      target: "Utrzymać równe tempo do mety",
    },
  ];
  const blocks = [
    [
      "Punkt odniesienia",
      "Powtórz spokojną jazdę na tej samej trasie i z tym samym miernikiem.",
      "Porównaj tętno i RPE przy zbliżonej mocy w dwóch jazdach.",
    ],
    [
      "Odporność na zmęczenie",
      "Sprawdź, czy pod koniec długiej jazdy utrzymujesz moc bez wzrostu RPE ponad plan. Gravel 200 potraktuj jako próbę.",
      "Zestaw ostatnie 30 minut z początkiem jazdy. Oceń też stan nóg następnego dnia.",
    ],
    [
      "Specyfika ultra",
      "Po regeneracji sprawdź pozycję i tempo na długiej trasie z wyposażeniem startowym.",
      "Zapisz, po jakim czasie pojawia się dyskomfort oraz czy wymusza zmianę pozycji.",
    ],
    [
      "Gotowość startowa",
      "Ogranicz kumulowanie zmęczenia i dopracuj logistykę odcinków nocnych.",
      "Przed startem sprawdź reakcję na krótki, znany wysiłek oraz gotowość sprzętu.",
    ],
  ].map(([name, objective, checkpoint], i) => ({
    name,
    objective,
    checkpoint,
    start: day([0, 28, 56, 98][i]),
    end: day([27, 55, 97, 111][i]),
  }));
  const proposal: Proposal = {
    approach: "Równe tempo po wielu godzinach",
    reasoning:
      "Pierwszy start służy sprawdzeniu założeń przed głównym celem. Wynik na krótszej trasie nie wystarczy do przewidzenia tempa po nocy jazdy.",
    blocks,
    assessments: [
      {
        index: 0,
        verdict: "plausible",
        demands: "Tempo na zmiennej nawierzchni i dobór sprzętu.",
        reason:
          "Kryterium sukcesu to zebranie danych. Zrezygnuj z walki o czas, jeśli zakłóci próbę.",
      },
      {
        index: 1,
        verdict: "unknown",
        demands:
          "Utrzymanie pozycji, mocy i koncentracji podczas jazdy nocnej.",
        reason:
          "Brakuje porównania mocy z początku i końca wielogodzinnej jazdy.",
      },
    ],
    limitations: ["Brak porównywalnych prób po dużej pracy mechanicznej."],
    questions: ["Jak długo możesz utrzymać pozycję startową bez dyskomfortu?"],
    tests: [
      {
        name: "Kontrola wytrzymałości",
        day: day(21),
        protocol:
          "Na znanej trasie porównaj dwa równe odcinki przy zbliżonej mocy. Zanotuj tętno, warunki i RPE.",
        decision:
          "Jeśli odczuwalny koszt rośnie, sprawdź warunki i regenerację przed wydłużeniem jazdy.",
      },
      {
        name: "Próba po zmęczeniu",
        day: day(84),
        protocol:
          "Powtórz odcinek kontrolny pod koniec długiej jazdy, z tym samym źródłem mocy.",
        decision:
          "Jeżeli nie utrzymujesz tempa przy założonym RPE, skoryguj tempo startowe.",
      },
    ],
    testing_reason:
      "Dwie porównywalne próby pozwolą sprawdzić, czy utrzymanie tej samej mocy po kilku godzinach kosztuje mniej.",
  };
  return {
    goals,
    enabled: false,
    model: "Demo",
    context: {},
    blockers: [],
    versions: [
      {
        id: "sample",
        state: "draft",
        model: "Przykład",
        needs_review: false,
        proposal,
        goals,
      },
    ],
  };
}
function GoalTitle({ goal: g }: { goal: Goal }) {
  return (
    <>
      <small>
        {g.priority} · {date(g.day)}
      </small>
      <strong>{g.name}</strong>
      <p>
        {[
          g.target || g.goal_text,
          g.distance_km ? g.distance_km + " km" : "",
          g.target_time_s ? duration(g.target_time_s) : "",
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
    </>
  );
}
export function Season({
  athlete,
  visible,
  dirty,
  profile,
  coach,
  onChanged,
}: {
  athlete: string;
  visible: boolean;
  dirty: boolean;
  profile: () => void;
  coach: () => void;
  onChanged: (accepted: boolean) => void;
}) {
  const [data, setData] = useState<Data | null>(null),
    [chosen, choose] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [remarks, setRemarks] = useState(""),
    [share, setShare] = useState(false);
  const url = "strategy?athlete_id=" + athlete;
  useEffect(() => {
    if (!visible) return;
    setShare(false);
    if (!athlete) {
      setData((v) => v || demo());
      return;
    }
    let alive = true;
    api<Data>(url)
      .then((v) => {
        if (alive) {
          setData(v);
          setError("");
        }
      })
      .catch(() => {
        if (alive)
          setError("Nie udało się odczytać strategii. Sprawdź API i migracje.");
      });
    return () => {
      alive = false;
    };
  }, [visible, url, athlete]);
  if (!visible) return null;
  if (!data) return <section>{error || "Pobieram cele i historię…"}</section>;
  const info = data;
  const draft = info.versions.find((v) => v.state === "draft");
  const current =
    info.versions.find((v) => v.id === chosen) || draft || info.versions[0];
  const p = current?.proposal;
  async function action(kind: "generate" | "accept" | "reject") {
    setBusy(true);
    setError("");
    try {
      if (!athlete) {
        if (kind === "generate") {
          setData(demo());
          choose("");
        } else
          setData({
            ...info,
            versions:
              kind === "reject" ? [] : [{ ...current, state: "active" }],
          });
        onChanged(kind === "accept");
        return;
      }
      const result =
        kind === "generate"
          ? await api<Version>(url, "POST", { remarks, share_context: share })
          : await api<Version>(
              "strategy/" + current.id + "?athlete_id=" + athlete,
              "PATCH",
              { action: kind },
            );
      const others = info.versions.filter(
        (v) => v.state === "active" && kind !== "accept",
      );
      setData({
        ...info,
        versions: kind === "reject" ? others : [result, ...others],
      });
      choose(kind === "reject" ? "" : result.id);
      setShare(false);
      setRemarks("");
      const fresh = await api<Data>(url);
      setData(fresh);
      onChanged(kind === "accept");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      setError(
        msg.includes("409")
          ? "Dane lub wersja strategii uległy zmianie. Odśwież widok przed kolejną decyzją."
          : msg.includes("502")
            ? "Nie uzyskano poprawnej strategii. Sprawdź ustawienia API i kompletność danych."
            : "Nie udało się potwierdzić wyniku. Otwórz zakładkę ponownie, żeby sprawdzić zapis.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="season">
      {!athlete && (
        <p className="demoNotice">
          Przykładowy sezon · fikcyjne starty i daty. Decyzje w demo znikają po
          odświeżeniu.
        </p>
      )}
      <div className="seasonTop">
        <div>
          <small>Strategia sezonu</small>
          <h2>
            {current?.state === "active"
              ? "Zatwierdzona strategia"
              : current
                ? "Propozycja trenera"
                : "Przygotuj strategię"}
          </h2>
        </div>
        {info.versions.length > 1 && (
          <div className="views">
            {info.versions.map((v) => (
              <button
                key={v.id}
                aria-pressed={current.id === v.id}
                onClick={() => choose(v.id)}
              >
                {v.state === "active" ? "Obowiązująca" : "Nowa propozycja"}
              </button>
            ))}
          </div>
        )}
      </div>
      {dirty && (
        <p role="alert">
          Zapisz lub odrzuć zmiany w profilu przed podjęciem decyzji.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {current?.needs_review && (
        <p role="alert">
          Dane lub terminy się zmieniły. Strategia wymaga ponownej oceny.
        </p>
      )}
      {p && (
        <div className="hero">
          <div>
            <small>
              {p.blocks.length} bloków · {p.tests.length} prób kontrolnych
            </small>
            <h2>{p.approach}</h2>
            <p>
              {date(p.blocks[0].start)} –{" "}
              {date(p.blocks[p.blocks.length - 1].end)}
            </p>
          </div>
          <p>{p.reasoning}</p>
        </div>
      )}
      <div className="seasonGrid">
        <div>
          {p && (
            <section>
              <small>Przebieg sezonu</small>
              <h2>Bloki przygotowań</h2>
              {p.blocks.map((b, i) => (
                <details className="phase" key={current.id + i} open={i === 0}>
                  <summary>
                    <span>{String(i + 1).padStart(2, "0")}</span>
                    <div>
                      <strong>{b.name}</strong>
                      {date(b.start)} – {date(b.end)}
                    </div>
                  </summary>
                  <p>{b.objective}</p>
                  <div className="checkpoint">
                    <b>Warunek przejścia</b>
                    <p>{b.checkpoint}</p>
                  </div>
                </details>
              ))}
            </section>
          )}
          {p && (
            <section>
              <small>Kontrola postępu</small>
              <h2>Testy</h2>
              <p>{p.testing_reason}</p>
              {p.tests.map((t) => (
                <div key={t.day} className="record">
                  <small>{date(t.day)}</small>
                  <strong>{t.name}</strong>
                  <p>{t.protocol}</p>
                  <p>
                    <b>Decyzja</b> · {t.decision}
                  </p>
                </div>
              ))}
            </section>
          )}
          {p && (
            <section>
              <h2>Co wymaga sprawdzenia?</h2>
              {[...p.limitations, ...p.questions].map((s, i) => (
                <p key={i}>{s}</p>
              ))}
              {current.state === "draft" ? (
                <>
                  <p>
                    Akceptacja ustala kierunek przygotowań. Kalendarz, FTP i
                    strefy pozostają bez zmian.
                  </p>
                  <div className="choices">
                    <button
                      className="primary"
                      disabled={busy || dirty || current.needs_review}
                      onClick={() => action("accept")}
                    >
                      Zatwierdź strategię
                    </button>
                    <button disabled={busy} onClick={() => action("reject")}>
                      Odrzuć propozycję
                    </button>
                  </div>
                </>
              ) : (
                <p role="status">
                  {athlete
                    ? "Trener uwzględni tę strategię w kolejnych rozmowach."
                    : "Zatwierdzono w podglądzie."}
                </p>
              )}
              {athlete && <button onClick={coach}>Przejdź do trenera</button>}
            </section>
          )}
        </div>
        <div>
          <section>
            <small>{p ? "Ocena celów" : "Z profilu zawodnika"}</small>
            <h2>Starty i cele</h2>
            {p
              ? p.assessments.map((a) => (
                  <div className="record" key={a.index}>
                    <GoalTitle goal={current.goals[a.index]} />
                    <b>{labels[a.verdict]}</b>
                    <p>{a.reason}</p>
                    <p>{a.demands}</p>
                  </div>
                ))
              : info.goals.map((g, i) => (
                  <div className="record" key={i}>
                    <GoalTitle goal={g} />
                  </div>
                ))}
            {!info.goals.length && <p>Brak przyszłych celów z datą.</p>}
            {info.blockers.map((b) => (
              <p key={b}>{b}</p>
            ))}
            {athlete && <button onClick={profile}>Uzupełnij profil</button>}
          </section>
          {athlete ? (
            <section>
              <small>{info.model}</small>
              <h2>{draft ? "Uwagi do propozycji" : "Nowa propozycja"}</h2>
              {!info.enabled && (
                <p>Generowanie wymaga klucza OpenAI w konfiguracji serwera.</p>
              )}
              <label>
                Co trener ma rozważyć?
                <textarea
                  rows={3}
                  maxLength={1500}
                  placeholder="Np. start B potraktuj jako długi trening."
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                />
              </label>
              <details>
                <summary>Dane dołączane do zapytania</summary>
                <pre>
                  {JSON.stringify(
                    { ...info.context, previous_draft: draft?.proposal },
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
                />
                Wyślij aktualny profil, treningi, raporty, strategię i uwagi do
                płatnego API OpenAI.
              </label>
              <button
                className="primary"
                disabled={
                  !info.enabled ||
                  busy ||
                  dirty ||
                  !share ||
                  !!info.blockers.length
                }
                onClick={() => action("generate")}
              >
                {busy
                  ? "Trwa zapis…"
                  : draft
                    ? "Przygotuj nową wersję"
                    : "Wygeneruj strategię"}
              </button>
              <p>
                Nowa propozycja zastąpi poprzedni szkic. Zatwierdzona wersja
                obowiązuje do czasu akceptacji kolejnej.
              </p>
            </section>
          ) : (
            !p && (
              <button onClick={() => action("generate")}>
                Przywróć przykład
              </button>
            )
          )}
        </div>
      </div>
    </div>
  );
}
