"use client";
import { useState } from "react";
import { api, duration, message, value, type Detail } from "./journal";

type Metric = {
  average: number | null;
  coverage: number;
  target?: number[];
  within_range?: number;
  average_in_range?: boolean;
};
type Rep = {
  number: number;
  start_s: number;
  end_s: number;
  metrics: Record<string, Metric>;
};
type Half = { power_w: number; hr_bpm: number; ef: number; coverage: number };
type Peak = {
  seconds: number;
  early_w: number;
  late_w: number;
  late_early_pct: number;
  measured_work_before_late_kj: number;
  work_coverage: number | null;
};
export type Quality = {
  status: string;
  source?: {
    recording_source: string | null;
    selected: Record<string, boolean>;
  };
  duration_s?: number;
  channels?: Record<string, Metric>;
  heat_planned?: boolean;
  interval?: { status: string; offset_s?: number | null; repetitions: Rep[] };
  decoupling?: { status: string; drift_pct?: number; halves?: Half[] };
  durability?: {
    status: string;
    windows: Peak[];
    measured_work_kj?: number;
    work_coverage?: number;
  };
  comparable?: {
    day: string;
    duration_s: number;
    power_w: number;
    drift_pct: number;
  }[];
  refresh_error?: boolean;
};
const statuses: Record<string, string> = {
  not_imported: "Nie pobrano jeszcze przebiegów.",
  stale: "Zmieniły się dane sesji lub plan. Odśwież analizę.",
  no_source: "Brak dostępnego zapisu Intervals.icu.",
  not_configured: "Brak konfiguracji Intervals.icu na serwerze.",
  profile_unbound: "Konto Intervals.icu nie jest przypisane do tego profilu.",
  provider_unavailable:
    "Intervals.icu nie udostępnił przebiegów. Spróbuj ponownie.",
  missing_time: "Brak jawnego czasu próbek.",
  invalid_time: "Nieprawidłowa oś czasu.",
  incomplete_timeline: "Przebieg nie pokrywa zapisanego czasu aktywności.",
  missing_channels: "Brak użytecznych przebiegów pomiarowych.",
  invalid_streams: "Nieobsługiwany format przebiegów.",
  duplicate_channel: "Niejednoznaczne źródło kanału.",
  missing_paired_data: "Brak mocy i tętna z tego samego zapisu.",
  too_short: "Za krótki zapis do tej metody.",
  heat_context: "Zaplanowany HEAT — nie oceniam standardowego decouplingu.",
  interval_context:
    "Sesja interwałowa — porównanie połówek nie jest miarodajne.",
  insufficient_coverage: "Za mało poprawnych próbek.",
  variable_power: "Nierówny wysiłek lub różna moc połówek.",
  missing_power: "Brak przebiegu mocy.",
  alignment_outside_recording: "Plan wykracza poza obsługiwany czas zapisu.",
};
const units: Record<string, string> = {
  watts: "W",
  heartrate: "bpm",
  cadence: "rpm",
};
const labels: Record<string, string> = {
  watts: "Moc",
  heartrate: "Tętno",
  cadence: "Kadencja",
};
const pct = (n: number) => value(n * 100, "%", 1);
const time = (s: number) =>
  Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");

function MetricCell({ metric, channel }: { metric?: Metric; channel: string }) {
  if (!metric) return <span>—</span>;
  return (
    <div className="qualityCell">
      <strong>{value(metric.average, units[channel], 1)}</strong>
      {metric.target && (
        <small>
          Cel {metric.target.join("–")} {units[channel]}
        </small>
      )}
      {metric.within_range != null && (
        <small>{pct(metric.within_range)} ważnych próbek w zakresie</small>
      )}
      <small>Pokrycie {pct(metric.coverage)}</small>
    </div>
  );
}

export function QualityPanel({
  item,
  athlete,
  onChanged,
}: {
  item: Detail;
  athlete: string;
  onChanged: () => void;
}) {
  const [q, setQ] = useState<Quality>(
    item.quality || { status: "not_imported" },
  );
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [offset, setOffset] = useState(String(q.interval?.offset_s ?? 0));
  const [aligned, setAligned] = useState(false);
  if (!/ride|cycling|bike/i.test(item.sport)) return null;
  const reps = q.interval?.repetitions || [];
  const confirmed = q.interval?.status === "confirmed_schedule";
  async function load(confirm = false, reset = false) {
    setBusy(true);
    setNote("");
    try {
      const result = await api<Quality>(
        "sessions/" +
          item.id +
          "/quality?athlete_id=" +
          athlete +
          (confirm ? "&offset_s=" + encodeURIComponent(offset) : "") +
          (reset ? "&reset_alignment=true" : ""),
        "POST",
      );
      setQ(result);
      onChanged();
      setAligned(false);
      if (result.refresh_error)
        setNote("Nie udało się odświeżyć; wyświetlam ostatni aktualny wynik.");
    } catch (e) {
      setNote(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="qualityPanel">
      <div className="qualityHeading">
        <div>
          <small>Ocena wykonania</small>
          <h3>Jakość treningu</h3>
        </div>
        <button disabled={!athlete || busy} onClick={() => load()}>
          {busy
            ? "Analizuję…"
            : q.status === "available"
              ? "Odśwież analizę"
              : "Pobierz przebiegi"}
        </button>
      </div>
      {!athlete && (
        <small>Podgląd przykładowych pomiarów, nie Twoje dane.</small>
      )}
      {note && <p role="status">{note}</p>}
      {q.status !== "available" ? (
        <p>
          {statuses[q.status] || "Brak analizy przebiegów."} Brak wyniku nie
          oznacza niewykonania treningu.
        </p>
      ) : (
        <>
          <p className="qualitySource">
            Zapis: {q.source?.recording_source || "nieokreślone urządzenie"} ·{" "}
            {duration(q.duration_s ?? null)} czasu rejestracji. Nie łączę
            przebiegów z różnych urządzeń.
          </p>
          <div className="qualityMetrics">
            {Object.entries(q.channels || {}).map(([k, m]) => (
              <div key={k}>
                <small>{labels[k]}</small>
                <MetricCell metric={m} channel={k} />
              </div>
            ))}
          </div>
          {reps.length > 0 && (
            <>
              <h4>
                Powtórzenia{" "}
                <span
                  className={"qualityPill " + (confirmed ? "confirmed" : "")}
                >
                  {confirmed ? "Rozkład potwierdzony" : "Orientacyjnie"}
                </span>
              </h4>
              <p>
                {confirmed
                  ? "Ocena według potwierdzonego rozkładu czasu. Nie jest to automatyczne rozpoznanie rzeczywistych okrążeń."
                  : "Okna odcinków wynikają z planu od początku zapisu. Potwierdź zgodność wszystkich odcinków i przerw przed interpretacją."}
              </p>
              <div className="qualityTable" tabIndex={0}>
                <table>
                  <thead>
                    <tr>
                      <th>Odcinek</th>
                      {Object.keys(units).map((k) => (
                        <th key={k}>{labels[k]}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {reps.map((r) => (
                      <tr key={r.number}>
                        <td>
                          <strong>{r.number}</strong>
                          <small>
                            {time(r.start_s)}–{time(r.end_s)}
                          </small>
                        </td>
                        {Object.keys(units).map((k) => (
                          <td key={k}>
                            <MetricCell metric={r.metrics[k]} channel={k} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <small>
                Brak celu może oznaczać brak zgodnego odniesienia lub krótkie
                odcinki HR. Pokrycie niższe niż 90% nie wystarcza do wyniku.
              </small>
              {athlete && (
                <form
                  className="qualityAlignment"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (aligned) load(true);
                  }}
                >
                  <label>
                    Przesunięcie początku planu względem zapisu (sekundy)
                    <input
                      type="number"
                      min="0"
                      max={Math.max(0, (q.duration_s || 1) - 1)}
                      step="1"
                      value={offset}
                      onChange={(e) => {
                        setOffset(e.target.value);
                        setAligned(false);
                      }}
                      required
                      disabled={busy}
                    />
                  </label>
                  <label className="qualityCheck">
                    <input
                      type="checkbox"
                      checked={aligned}
                      onChange={(e) => setAligned(e.target.checked)}
                      disabled={busy}
                    />{" "}
                    Potwierdzam, że wszystkie odcinki i przerwy przebiegały
                    według tego rozkładu czasu (bez dodatkowych postojów).
                  </label>
                  <div className="qualityActions">
                    <button disabled={busy || !aligned}>
                      Potwierdź rozkład
                    </button>
                    {confirmed && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => load(false, true)}
                      >
                        Cofnij potwierdzenie
                      </button>
                    )}
                  </div>
                </form>
              )}
            </>
          )}
          <h4>Decoupling · moc / tętno</h4>
          {q.decoupling?.status === "steady_estimate" ? (
            <>
              <div className="qualityDrift">
                <strong>{value(q.decoupling.drift_pct ?? null, "%", 2)}</strong>
                <small>zmiana efektywności W/bpm</small>
              </div>
              <div className="qualityTable">
                <table>
                  <thead>
                    <tr>
                      <th>Część</th>
                      <th>Moc</th>
                      <th>Tętno</th>
                      <th>W/bpm</th>
                    </tr>
                  </thead>
                  <tbody>
                    {q.decoupling.halves?.map((h, i) => (
                      <tr key={i}>
                        <td>{i ? "Druga" : "Pierwsza"}</td>
                        <td>{value(h.power_w, "W", 1)}</td>
                        <td>{value(h.hr_bpm, "bpm", 1)}</td>
                        <td>{h.ef.toFixed(3)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <small>
                Dwie równe połowy po pominięciu pierwszych i ostatnich 10 min.
                Wpływ temperatury, płynów, terenu i zmęczenia wymaga
                interpretacji.
              </small>
            </>
          ) : (
            <p>
              {statuses[q.decoupling?.status || ""] ||
                "Brak porównania połówek."}
            </p>
          )}
          <h4>Durability · moc po wykonanej pracy</h4>
          {q.durability?.status === "observed_peaks" ? (
            <>
              <div className="qualityTable" tabIndex={0}>
                <table>
                  <thead>
                    <tr>
                      <th>Czas</th>
                      <th>Wcześnie</th>
                      <th>Późno</th>
                      <th>Późno / wcześnie</th>
                      <th>Praca przed późnym</th>
                    </tr>
                  </thead>
                  <tbody>
                    {q.durability.windows.map((w) => (
                      <tr key={w.seconds}>
                        <td>{w.seconds / 60} min</td>
                        <td>{value(w.early_w, "W", 1)}</td>
                        <td>{value(w.late_w, "W", 1)}</td>
                        <td>{value(w.late_early_pct, "%", 1)}</td>
                        <td>
                          {value(w.measured_work_before_late_kj, "kJ")}
                          <small>
                            pokrycie{" "}
                            {w.work_coverage == null
                              ? "—"
                              : pct(w.work_coverage)}
                          </small>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <small>
                Najlepsze zaobserwowane okna w pierwszej i ostatniej ⅓ jazdy.
                Nie są testem maksymalnym. Praca przy lukach jest dolną granicą.
              </small>
            </>
          ) : (
            <p>
              {statuses[q.durability?.status || ""] ||
                "Brak porównywalnych okien."}
            </p>
          )}
          <h4>Porównywalne jazdy</h4>
          {q.comparable?.length ? (
            <>
              <div className="qualityTable">
                <table>
                  <thead>
                    <tr>
                      <th>Data</th>
                      <th>Czas</th>
                      <th>Moc</th>
                      <th>Decoupling</th>
                    </tr>
                  </thead>
                  <tbody>
                    {q.comparable.map((c, i) => (
                      <tr key={i}>
                        <td>{c.day}</td>
                        <td>{duration(c.duration_s)}</td>
                        <td>{value(c.power_w, "W", 1)}</td>
                        <td>{value(c.drift_pct, "%", 2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <small>
                Podobny czas, moc, znana konfiguracja i rodzaj treningu. Warunki
                środowiska nie są zweryfikowane.
              </small>
            </>
          ) : (
            <p>
              Za mało podobnych jazd ze znaną konfiguracją do porównania. Nie
              wyciągam wniosku o progresie.
            </p>
          )}
          <p className="qualityCoachLink">
            Trener otrzymuje te wyniki jako dowody przy planowaniu i korektach.
            Nie zmieniamy na ich podstawie automatycznie FTP.
          </p>
        </>
      )}
    </section>
  );
}
