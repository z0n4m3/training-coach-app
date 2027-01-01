import { FormEvent, useEffect, useRef, useState } from "react";
import { api, shift, monday } from "./journal";
import { Note, rememberDemo, demoContext } from "./profile";

type Turn = {
  id: string;
  question: string;
  answer: string;
  state: "pending" | "accepted" | "rejected" | "none";
  proposal: Note | null;
  created_at: string;
  model: string;
};
type History = {
  enabled: boolean;
  model: string;
  turns: Turn[];
  context: Record<string, unknown>;
};
const categories: Record<string, string> = {
  constraint: "Ograniczenie",
  preference: "Preferencja",
  observation: "Obserwacja",
};
export const TEST_REVIEW_QUESTION =
  "Oceń moje testy i progres. Czy potrzebuję kolejnego testu? Zaproponuj właściwy protokół i termin albo uzasadnij odroczenie, uwzględniając cel, blok i regenerację.";
const scenarios = [
  "W przyszłym tygodniu mam delegację od czwartku do piątku. Nie będę wtedy trenować.",
  "Ostatnie tempo było cięższe, niż zakładałem. Co sprawdzić?",
  "Wolę robić długie jazdy w soboty. Zapamiętaj to.",
  TEST_REVIEW_QUESTION,
];
const localDay = (d: Date) =>
  new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
function simulate(question: string): Turn {
  const ctx = demoContext();
  const i = scenarios.indexOf(question);
  const proposal =
    i === 0
      ? {
          text: "Delegacja bez możliwości treningu.",
          category: "constraint",
          since: localDay(shift(monday(), 10)),
          until: localDay(shift(monday(), 11)),
        }
      : i === 2
        ? {
            text: "Długie jazdy najlepiej planować w soboty.",
            category: "preference",
            since: ctx.today,
            until: null,
          }
        : null;
  const answer =
    [
      "Zostawiłbym czwartek i piątek wolne. Nie kumulowałbym obu treningów w środę. Jeśli w delegację wypada kluczowy akcent, najpierw sprawdziłbym możliwość przeniesienia go na wtorek. Czy w sobotę po powrocie masz czas na dłuższą jazdę?",
      "W przykładowym raporcie po tempie RPE wyniosło 7 przy celu 4–6, a zmęczenie nóg 4/5. Samo ukończenie wszystkich minut nie uzasadnia zwiększenia obciążenia. Sprawdziłbym moc i tętno w ostatnim powtórzeniu. Co ograniczało Cię bardziej — nogi czy oddech?",
      "Sobotę potraktuję jako preferowany dzień długiej jazdy. Zanim zaplanujemy weekend, warto sprawdzić dostępność i obciążenie z piątku. Zatwierdź wpis, jeśli to stała preferencja.",
      "W przykładowym UDT-26 porównanie dotyczy pracy wstępnej i mocy 5/20 min z tego samego miernika. Nie wykorzystam go do zmiany FTP. Rozważmy powtórzenie przy porównywalnym obciążeniu i przerwie, ale najpierw sprawdźmy regenerację oraz termin kolejnego startu. Propozycję FTP z testu 20 min oceń osobno dla każdego miernika.",
    ][i] ||
    "W tym przykładzie trener sprawdziłby wykonanie bodźca, odczucia i aktualność danych przed decyzją. To stała odpowiedź demonstracyjna, nie analiza Twojej sesji.";
  return {
    id: String(Date.now()),
    question,
    answer,
    proposal,
    state: proposal ? "pending" : "none",
    created_at: new Date().toISOString(),
    model: "Scenariusz demo",
  };
}
function handoff(t: Turn) {
  const text =
    "Materiał z rozmowy do ponownej oceny (niezatwierdzona sugestia).\nZawodnik: " +
    t.question.slice(0, 600) +
    "\nTrener: " +
    t.answer.slice(0, 790);
  return text.slice(0, 1500);
}
function problem(e: unknown) {
  const s = e instanceof Error ? e.message : "";
  if (s.includes("429"))
    return "Limit zapytań lub środków API. Sprawdź konto OpenAI.";
  if (s.includes("504") || s.includes("timeout"))
    return "Przekroczono czas oczekiwania. Odśwież rozmowę przed ponowieniem.";
  if (s.includes("502"))
    return "Nie udało się uzyskać poprawnej odpowiedzi. Sprawdź model i klucz na serwerze.";
  if (s.includes("409"))
    return "Sprawdź pojemność pamięci i odśwież rozmowę. Wpis mógł już zostać rozpatrzony.";
  return "Nie udało się wykonać operacji. Sprawdź połączenie z API.";
}
export function Chat({
  athlete,
  visible,
  dirty,
  openProfile,
  requestedQuestion,
  onHandoff,
  onChanged,
}: {
  athlete: string;
  visible: boolean;
  dirty: boolean;
  openProfile: () => void;
  requestedQuestion?: { text: string; serial: number } | null;
  onHandoff: (
    kind: "adjustment" | "weekly",
    text: string,
    week?: 0 | 1,
  ) => void;
  onChanged: () => void;
}) {
  const demo = !athlete;
  const url = "chat?athlete_id=" + athlete;
  const [data, setData] = useState<History | null>(null),
    [text, setText] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [consent, agree] = useState(false),
    [refresh, reload] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (requestedQuestion) setText((old) => old || requestedQuestion.text);
  }, [requestedQuestion]);
  useEffect(() => {
    if (!visible) return;
    agree(false);
    let alive = true;
    if (demo) {
      setData(
        (v) =>
          v || {
            enabled: false,
            model: "Demo offline",
            turns: [],
            context: {},
          },
      );
      return;
    }
    api<History>(url)
      .then((v) => {
        if (alive) {
          setData(v);
          setError("");
        }
      })
      .catch((e) => {
        if (alive) setError(problem(e));
      });
    return () => {
      alive = false;
    };
  }, [url, visible, refresh, demo]);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [visible, data?.turns.length, busy]);
  if (!visible) return null;
  if (!data)
    return (
      <section>
        {error || "Wczytuję rozmowę…"}{" "}
        {error && <button onClick={() => reload((v) => v + 1)}>Ponów</button>}
      </section>
    );
  const history = data;
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  }
  async function send(question: string) {
    if (!question.trim() || dirty || busy || (!demo && !consent)) return;
    await run(async () => {
      const turn = demo
        ? simulate(question)
        : await api<Turn>(url, "POST", {
            question: question.trim(),
            share_context: true,
          });
      setData({ ...history, turns: [...history.turns, turn].slice(-50) });
      setText("");
      onChanged();
      if (!demo) reload((v) => v + 1);
    });
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    void send(text);
  }
  function decide(turn: Turn, accept: boolean) {
    void run(async () => {
      const next = demo
        ? {
            ...turn,
            state: accept ? ("accepted" as const) : ("rejected" as const),
          }
        : await api<Turn>(
            "chat/" + turn.id + "?athlete_id=" + athlete,
            "PATCH",
            { action: accept ? "accept" : "reject" },
          );
      if (demo && accept && turn.proposal) rememberDemo(turn.proposal);
      setData({
        ...history,
        turns: history.turns.map((t) => (t.id === turn.id ? next : t)),
      });
      onChanged();
      if (!demo) reload((v) => v + 1);
    });
  }
  function clear() {
    if (
      !window.confirm(
        "Usunąć całą lokalną historię rozmowy? Zatwierdzone wpisy profilu pozostaną.",
      )
    )
      return;
    void run(async () => {
      if (!demo) await api(url, "DELETE");
      setData({ ...history, turns: [], context: {} });
      onChanged();
      if (!demo) reload((v) => v + 1);
    });
  }
  return (
    <div className="chatGrid">
      <section>
        <small>{demo ? "Demo offline" : history.model}</small>
        <h2>Rozmowa z trenerem</h2>
        {dirty && (
          <p role="alert">
            Zapisz lub odrzuć zmiany w profilu, aby skorzystać z rozmowy.
          </p>
        )}
        {demo ? (
          <p>
            Wybierz gotową wiadomość. Odpowiedzi są przykładami, bez połączenia
            z AI.
          </p>
        ) : (
          !history.enabled && (
            <p role="status">
              Rozmowa jest wyłączona. Ustaw OPENAI_API_KEY na serwerze i uruchom
              ponownie API. Nie wklejaj klucza do rozmowy.
            </p>
          )
        )}
        <div
          className="thread"
          ref={box}
          role="log"
          aria-label="Historia rozmowy"
        >
          {!history.turns.length && (
            <div className="coach">
              <strong>Co zmieniło się od ostatniego treningu?</strong>
              <p>
                Opisz odczucia, zmianę dostępności albo wątpliwość dotyczącą
                planu.
              </p>
            </div>
          )}
          {history.turns.map((t) => (
            <article key={t.id}>
              <div className="athleteText">{t.question}</div>
              <small>
                {t.model} ·{" "}
                {new Date(t.created_at).toLocaleString("pl-PL", {
                  day: "numeric",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </small>
              <div className="answer">{t.answer}</div>
              {t.state !== "rejected" && (
                <div className="wfTransfer">
                  <small>
                    Przenieś do uwag, bez automatycznej zmiany planu
                  </small>
                  <div>
                    <button
                      disabled={busy || dirty}
                      onClick={() => onHandoff("adjustment", handoff(t))}
                    >
                      Korekta
                    </button>
                    <button
                      disabled={busy || dirty}
                      onClick={() => onHandoff("weekly", handoff(t), 0)}
                    >
                      Bieżący tydzień
                    </button>
                    <button
                      disabled={busy || dirty}
                      onClick={() => onHandoff("weekly", handoff(t), 1)}
                    >
                      Następny tydzień
                    </button>
                  </div>
                </div>
              )}
              {t.proposal && (
                <div className="suggestion">
                  <small>
                    {categories[t.proposal.category]} ·{" "}
                    {t.state === "pending"
                      ? "do decyzji"
                      : t.state === "accepted"
                        ? "zaakceptowano"
                        : "odrzucono"}
                  </small>
                  <strong>{t.proposal.text}</strong>
                  <p>
                    Od {t.proposal.since}
                    {t.proposal.until
                      ? " do " + t.proposal.until
                      : " · bez terminu końcowego"}
                  </p>
                  {t.state === "pending" && (
                    <div className="choices">
                      <button
                        className="primary"
                        disabled={busy || dirty}
                        onClick={() => decide(t, true)}
                      >
                        Zapisz w pamięci
                      </button>
                      <button disabled={busy} onClick={() => decide(t, false)}>
                        Odrzuć
                      </button>
                    </div>
                  )}
                  {t.state === "accepted" && (
                    <button onClick={openProfile}>Otwórz profil</button>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
        {error && <p role="alert">{error}</p>}
        {demo ? (
          <div className="scenarios">
            {(requestedQuestion
              ? [
                  requestedQuestion.text,
                  ...scenarios.filter((s) => s !== requestedQuestion.text),
                ]
              : scenarios
            ).map((s) => (
              <button key={s} disabled={busy || dirty} onClick={() => send(s)}>
                {s}
              </button>
            ))}
          </div>
        ) : (
          <form onSubmit={submit}>
            {requestedQuestion && text !== requestedQuestion.text && (
              <div className="wfTransfer">
                <button
                  type="button"
                  onClick={() => {
                    if (
                      !text ||
                      confirm(
                        "Zastąpić bieżącą wiadomość pytaniem z wybranego widoku?",
                      )
                    )
                      setText(requestedQuestion.text);
                  }}
                >
                  Wstaw pytanie z wybranego widoku
                </button>
              </div>
            )}
            <fieldset disabled={busy || dirty || !history.enabled}>
              <label>
                Wiadomość
                <textarea
                  maxLength={3000}
                  rows={4}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="Co chcesz omówić?"
                />
              </label>
              <details>
                <summary>Dane dołączane do wiadomości</summary>
                <p>
                  Stan przy ostatnim odczycie. Serwer odświeży dane przed
                  wysłaniem.
                </p>
                <pre>{JSON.stringify(history.context, null, 2)}</pre>
              </details>
              <label className="consent">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => agree(e.target.checked)}
                />
                Wyślij do OpenAI wiadomość, dane profilu, treningi, raporty i
                ostatnią rozmowę. Zapytanie korzysta z płatnego API.
              </label>
              <button className="primary" disabled={!consent || !text.trim()}>
                {busy ? "Czekam na odpowiedź…" : "Wyślij do trenera"}
              </button>
            </fieldset>
          </form>
        )}
      </section>
      <div>
        <section>
          <small>Jak działa trener</small>
          <h2>Co bierze pod uwagę?</h2>
          <div className="record">
            <strong>Cele i ograniczenia</strong>
            <p>
              Priorytety sezonu, dostępność, aktualne wpisy w pamięci i progi
              dla różnych źródeł mocy.
            </p>
          </div>
          <div className="record">
            <strong>Wykonanie i reakcja</strong>
            <p>
              Podsumowanie 28 dni, do 12 ostatnich sesji, 5 raportów i plan na
              najbliższe 14 dni.
            </p>
          </div>
          <div className="record">
            <strong>Twoja decyzja</strong>
            <p>
              Propozycję możesz zapisać w profilu lub odrzucić. Rozmowa nie
              zmienia kalendarza, FTP ani stref.
            </p>
            <button onClick={openProfile}>Profil i pamięć</button>
          </div>
        </section>
        <section>
          <h3>Historia</h3>
          <p>
            {demo
              ? "Wersja demo działa do odświeżenia strony."
              : "Lokalnie widzisz ostatnie 50 odpowiedzi. Model dostaje do 8 poprzednich wymian, z pominięciem odrzuconych propozycji."}
          </p>
          {!demo && (
            <button disabled={busy} onClick={() => reload((v) => v + 1)}>
              Odśwież
            </button>
          )}{" "}
          <button disabled={busy || !history.turns.length} onClick={clear}>
            Usuń historię
          </button>
        </section>
      </div>
    </div>
  );
}
