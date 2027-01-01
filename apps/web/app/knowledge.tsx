import { useEffect, useState } from "react";
import { api } from "./journal";
import foundation from "./knowledge-sample.json";

export type Source = {
  id: string;
  title: string;
  url: string;
  year: string;
  tier: string;
  topic: string;
  takeaway?: string;
  abstract?: string;
  journal?: string;
  types?: string[];
};
type Catalog = {
  reviewed_on: string;
  foundation: Source[];
  recent: Source[];
  enabled: boolean;
  last_attempt: string | null;
  topics: Record<string, { status: string; checked_at: string | null }>;
};
const topic: Record<string, string> = {
  heat: "Aklimatyzacja cieplna",
  recovery: "Obciążenie i regeneracja",
  strength: "Trening siłowy",
  endurance: "Wytrzymałość i durability",
};
const tier: Record<string, string> = {
  study: "Badanie pierwotne",
  consensus: "Konsensus",
  review: "Przegląd systematyczny",
  screened: "Wynik przesiewu",
};
export function Sources({ sources }: { sources?: Source[] }) {
  if (!sources?.length) return null;
  return (
    <div className="sourceList">
      <h3>Podstawa naukowa</h3>
      {sources.map((s) => (
        <div key={s.id}>
          <small>
            {tier[s.tier] || s.tier} · {s.year} · {s.id}
          </small>
          <a target="_blank" rel="noreferrer" href={s.url}>
            {s.title}
          </a>
        </div>
      ))}
    </div>
  );
}

export function Knowledge({
  visible,
  athlete,
}: {
  visible: boolean;
  athlete: string;
}) {
  const [data, setData] = useState<Catalog | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    if (!visible) return;
    let active = true;
    if (!athlete) {
      setData({
        reviewed_on: "2026-12-30",
        foundation,
        recent: [],
        enabled: false,
        last_attempt: null,
        topics: {},
      });
      return;
    }
    api<Catalog>("knowledge")
      .then((x) => {
        if (active) setData(x);
      })
      .catch(() => {
        if (active) setError("Nie udało się odczytać katalogu.");
      });
    return () => {
      active = false;
    };
  }, [visible, athlete]);
  async function refresh() {
    setBusy(true);
    setError("");
    try {
      setData(await api<Catalog>("knowledge", "POST"));
    } catch {
      setError(
        "Nie udało się odświeżyć. Trener nadal ma dostęp do zapisanych źródeł.",
      );
    } finally {
      setBusy(false);
    }
  }
  return !visible ? null : (
    <div className="season knowledge">
      <div className="seasonTop">
        <div>
          <small>Wiedza trenera</small>
          <h2>Badania i wytyczne</h2>
        </div>
        {athlete && (
          <button
            className="primary"
            disabled={busy || !data?.enabled}
            onClick={refresh}
          >
            {busy ? "Pobieram…" : "Sprawdź nowe publikacje"}
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <section className="hero">
            <div>
              <small>Podstawa zaleceń</small>
              <h2>{data.foundation.length} źródeł</h2>
              <p>Sprawdzone opracowania · {data.reviewed_on}</p>
            </div>
            <div>
              <small>Monitorowanie literatury</small>
              <h2>{data.recent.length}</h2>
              <p>
                {!athlete
                  ? "Podgląd offline"
                  : data.last_attempt
                    ? "Ostatnia próba " +
                      new Date(data.last_attempt).toLocaleDateString("pl-PL")
                    : "Pierwsze sprawdzenie przy generowaniu."}
              </p>
            </div>
          </section>
          <div className="seasonGrid">
            <div>
              <section>
                <h2>Sprawdzone zalecenia</h2>
                {data.foundation.map((s) => (
                  <article key={s.id} className="researchItem">
                    <small>
                      {topic[s.topic]} · {tier[s.tier]} · {s.year} · {s.id}
                    </small>
                    <h3>{s.title}</h3>
                    <p>{s.takeaway}</p>
                    <a href={s.url} target="_blank" rel="noreferrer">
                      Otwórz publikację
                    </a>
                  </article>
                ))}
              </section>
              <section>
                <h2>Najnowsze wyniki przesiewu</h2>
                <p>
                  Trener sprawdza typ publikacji i ograniczenia streszczenia.
                  Wyniki nie są automatycznie nowymi wytycznymi.
                </p>
                {data.recent.length ? (
                  data.recent.map((s) => (
                    <article key={s.id} className="researchItem">
                      <small>
                        {topic[s.topic]} · {s.year} · {s.journal} · {s.id}
                      </small>
                      <h3>{s.title}</h3>
                      <details>
                        <summary>Streszczenie</summary>
                        <p>{s.abstract}</p>
                      </details>
                      <a href={s.url} target="_blank" rel="noreferrer">
                        Publikacja w PubMed
                      </a>
                    </article>
                  ))
                ) : (
                  <p>Brak nowych pozycji w lokalnym katalogu.</p>
                )}
              </section>
            </div>
            <div>
              <section>
                <h2>Aktualizacje</h2>
                <p>
                  W działającej aplikacji publiczna baza Europe PMC jest
                  sprawdzana przy pierwszym zapytaniu do trenera, następnie co
                  siedem dni podczas korzystania z aplikacji. Nie są
                  przekazywane Twoje dane treningowe.
                </p>
                {Object.keys(topic).map((t) => (
                  <div className="existingWorkout" key={t}>
                    <b>{topic[t]}</b>
                    <div>
                      {data.topics[t]?.status === "ok"
                        ? "Sprawdzono"
                        : data.topics[t]?.status === "unavailable"
                          ? "Źródło niedostępne · zachowano poprzednie wyniki"
                          : "Oczekuje na sprawdzenie"}
                    </div>
                    <small>
                      {data.topics[t]?.checked_at &&
                        new Date(data.topics[t].checked_at!).toLocaleDateString(
                          "pl-PL",
                        )}
                    </small>
                  </div>
                ))}
                <p>
                  Informacja o publikacji nie zastępuje oceny jej jakości ani
                  indywidualnej gotowości do nowej metody.
                </p>
              </section>
              <section>
                <h2>HEAT w planie</h2>
                <p>
                  Trener może proponować kontrolowaną ekspozycję w ramach
                  spokojnej jazdy, gdy ma uzasadnienie i potwierdzisz gotowość.
                  Uwzględnia dodatkowy stres cieplny, a także możliwość
                  ograniczenia lub przerwania sesji.
                </p>
              </section>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
