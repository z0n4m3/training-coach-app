"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, duration, message, value } from "./journal";

type Protocol = "ftp20-v1" | "udt26-v1";
type Device = { id: string; name: string; category: string; active: boolean };
type Setup = {
  id: string;
  name: string;
  environment: string;
  discipline: string;
  device_roles: Record<string, Device>;
};
type Recording = {
  id: string;
  name: string | null;
  recording_source: string | null;
  start_at: string;
};
type Session = {
  id: string;
  start_at: string;
  indoor: boolean | null;
  duration_s: number | null;
  name: string;
  training_setup_id: string | null;
  recordings: Recording[];
};
type Comparison = {
  previous_day: string;
  previous_block?: string | null;
  setup_known: boolean;
  power20_delta_w: number;
  power20_delta_pct: number;
  power5_delta_w?: number;
  power5_delta_pct?: number;
  power20_delta_wkg?: number;
};
type Result = {
  test_id: string;
  day: string;
  tested_at: string;
  device_id: string;
  device: string;
  environment: string;
  discipline: string | null;
  protocol: string;
  mode: string;
  eligible: boolean;
  capture: boolean;
  reasons: string[];
  observed_w: number;
  measurement_window_s: number | null;
  power20_w?: number | null;
  power5_w?: number | null;
  power20_wkg?: number | null;
  power5_wkg?: number | null;
  body_mass_kg?: number | null;
  preload_kj?: number;
  preload_kj_kg?: number;
  target_preload_kj?: number;
  preload_s?: number;
  recovery_s?: number;
  estimated_ftp_w?: number | null;
  work_before20_kj?: number | null;
  comparison?: Comparison | null;
  block?: string | null;
  voided?: boolean;
  void_reason?: string | null;
};
type Candidate = {
  test_id: string;
  device_id: string;
  device: string;
  environment: string;
  discipline: string;
  current_ftp_w: number | null;
  proposed_ftp_w: number;
  delta_w: number | null;
  status: string;
  day: string;
  confidence: string;
};
type Recommendation = {
  device_id: string;
  device: string;
  environment: string;
  discipline: string;
  protocol: Protocol;
  status: string;
  age_days: number | null;
  last_day: string | null;
  review_after_days: number;
  cautions: string[];
};
type Proposal = {
  id: string;
  power_source: Device;
  source_performance_test: { id: string; tested_at: string; protocol: string };
  baseline_ftp_w: number | null;
  proposed_ftp_w: number;
  status: string;
  environment: string;
  discipline: string;
  decision_note?: string;
};
type Lab = {
  history: Result[];
  recommendations: Recommendation[];
  candidates: Candidate[];
  devices: Device[];
  setups: Setup[];
  sessions: Session[];
  proposals: Proposal[];
  today: string;
};
const protocolName = (p: string) =>
  p === "ftp20-v1" ? "FTP · 20 min" : p === "udt26-v1" ? "UDT-26" : p;
const ctxLabel = (env: string, disc: string | null) =>
  [
    env === "indoor" ? "Indoor" : "Outdoor",
    disc === "road"
      ? "Szosa"
      : disc === "gravel"
        ? "Gravel"
        : disc === "mtb"
          ? "MTB"
          : null,
  ]
    .filter(Boolean)
    .join(" · ");
const polDate = (s: string) =>
  new Date(s.length === 10 ? s + "T12:00:00" : s).toLocaleDateString("pl-PL", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
const signed = (n: number | null | undefined, unit: string, digits = 1) =>
  n == null ? "—" : (n > 0 ? "+" : "") + value(n, unit, digits);
const reason: Record<string, string> = {
  protocol_unconfirmed: "Niepotwierdzony protokół",
  conditions_unconfirmed: "Warunki niepotwierdzone",
  heat_context: "Ekspozycja cieplna",
  preload_outside_tolerance: "Praca poza tolerancją projektu ±5%",
  legacy_record: "Starszy zapis bez weryfikacji MVP 10",
  withdrawn: "Wycofany wynik",
};
const signalLabels: Record<string, string> = {
  baseline_missing: "Brak wyniku bazowego",
  review_measurement: "Sprawdź jakość ostatniego testu",
  review_due: "Rozważ powtórzenie",
  recent: "Aktualny wynik",
};
const cautionLabels: Record<string, string> = {
  recent_high_fatigue_or_effort: "Niedawny duży wysiłek lub zmęczenie",
  major_event_near: "Wkrótce start A",
  readiness_unknown: "Gotowość niepotwierdzona",
};
const demoDevices: Device[] = [
  { id: "demo-trainer", name: "Trenażer A", category: "trainer", active: true },
  {
    id: "demo-meter",
    name: "Miernik B",
    category: "power_meter",
    active: true,
  },
];
function demoData(): Lab {
  const offset = (d: number) => {
    const a = new Date();
    a.setDate(a.getDate() - d);
    return a.toISOString().slice(0, 10);
  };
  const common = {
    capture: true,
    eligible: true,
    mode: "manual",
    reasons: [],
    discipline: "road",
    measurement_window_s: 1200,
    body_mass_kg: 75,
    comparison: null,
    block: null,
  };
  const ftp = (
    id: string,
    days: number,
    device: Device,
    environment: string,
    w: number,
    delta?: number,
  ): Result => ({
    ...common,
    test_id: id,
    day: offset(days),
    tested_at: offset(days) + "T12:00:00Z",
    device_id: device.id,
    device: device.name,
    environment,
    protocol: "ftp20-v1",
    observed_w: w,
    power20_w: w,
    power20_wkg: w / 75,
    estimated_ftp_w: Math.round(w * 0.95 * 10) / 10,
    comparison:
      delta == null
        ? null
        : {
            previous_day: offset(65),
            setup_known: false,
            power20_delta_w: delta,
            power20_delta_pct: (delta / (w - delta)) * 100,
          },
  });
  const udt = (
    id: string,
    days: number,
    w20: number,
    w5: number,
    kj: number,
    delta?: number,
  ): Result => ({
    ...common,
    test_id: id,
    day: offset(days),
    tested_at: offset(days) + "T12:00:00Z",
    device_id: demoDevices[1].id,
    device: demoDevices[1].name,
    environment: "outdoor",
    protocol: "udt26-v1",
    observed_w: w20,
    power20_w: w20,
    power5_w: w5,
    power20_wkg: w20 / 75,
    power5_wkg: w5 / 75,
    preload_kj: kj,
    preload_kj_kg: kj / 75,
    target_preload_kj: 1950,
    preload_s: 10800,
    recovery_s: 600,
    estimated_ftp_w: null,
    block: "Budowa wytrzymałości",
    comparison:
      delta == null
        ? null
        : {
            previous_day: offset(75),
            setup_known: false,
            power20_delta_w: delta,
            power20_delta_pct: (delta / (w20 - delta)) * 100,
            power5_delta_w: 9,
            power5_delta_pct: 3.3,
            previous_block: "Baza",
          },
  });
  const history = [
    ftp("f-new", 5, demoDevices[0], "indoor", 258, 12),
    udt("u-new", 12, 226, 282, 1968, 14),
    ftp("f-out", 46, demoDevices[1], "outdoor", 278),
    ftp("f-old", 65, demoDevices[0], "indoor", 246),
    udt("u-old", 75, 212, 273, 1940),
  ];
  return {
    today: offset(0),
    history,
    devices: demoDevices,
    setups: [],
    sessions: [],
    proposals: [],
    candidates: [
      {
        test_id: "f-new",
        device_id: "demo-trainer",
        device: "Trenażer A",
        environment: "indoor",
        discipline: "road",
        current_ftp_w: 234,
        proposed_ftp_w: 245.1,
        delta_w: 11.1,
        status: "review_required",
        day: offset(5),
        confidence: "low",
      },
    ],
    recommendations: [
      {
        device_id: "demo-trainer",
        device: "Trenażer A",
        environment: "indoor",
        discipline: "road",
        protocol: "ftp20-v1",
        status: "recent",
        age_days: 5,
        last_day: offset(5),
        review_after_days: 42,
        cautions: [],
      },
      {
        device_id: "demo-meter",
        device: "Miernik B",
        environment: "outdoor",
        discipline: "road",
        protocol: "ftp20-v1",
        status: "review_due",
        age_days: 46,
        last_day: offset(46),
        review_after_days: 42,
        cautions: ["readiness_unknown"],
      },
      {
        device_id: "demo-meter",
        device: "Miernik B",
        environment: "outdoor",
        discipline: "road",
        protocol: "udt26-v1",
        status: "recent",
        age_days: 12,
        last_day: offset(12),
        review_after_days: 56,
        cautions: [],
      },
    ],
  };
}
type Obs = {
  device: string;
  mode: "manual" | "streams";
  p20: string;
  p5: string;
  work: string;
  preload: string;
  recovery: string;
  work20: string;
  recording: string;
  start: string;
  five: string;
  twenty: string;
};
const blank = (): Obs => ({
  device: "",
  mode: "manual",
  p20: "",
  p5: "",
  work: "",
  preload: "",
  recovery: "",
  work20: "",
  recording: "",
  start: "",
  five: "",
  twenty: "",
});
const optional = (s: string) => (s === "" ? null : Number(s));
function nowLocal() {
  const d = new Date();
  return new Date(+d - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

function CaptureForm({
  data,
  athlete,
  busy,
  submit,
}: {
  data: Lab;
  athlete: string;
  busy: boolean;
  submit: (v: unknown) => void;
}) {
  const [protocol, setProtocol] = useState<Protocol>("ftp20-v1"),
    [env, setEnv] = useState("indoor"),
    [disc, setDisc] = useState("road");
  const [linked, setLinked] = useState(""),
    [setup, setSetup] = useState(""),
    [mass, setMass] = useState(""),
    [obs, setObs] = useState<Obs[]>([blank()]);
  const [confirmed, setConfirmed] = useState(false),
    [completed, setCompleted] = useState(false),
    [conditions, setConditions] = useState(false),
    [heat, setHeat] = useState(false);
  const session = data.sessions.find((s) => s.id === linked);
  const available = data.devices.filter(
    (d) => env === "indoor" || d.category !== "trainer",
  );
  const setups = data.setups.filter(
    (s) => s.environment === env && s.discipline === disc,
  );
  function patch(i: number, key: keyof Obs, val: string) {
    setObs((old) => old.map((x, j) => (i === j ? { ...x, [key]: val } : x)));
    setConfirmed(false);
  }
  function link(id: string) {
    const s = data.sessions.find((x) => x.id === id);
    setLinked(id);
    setSetup(s?.training_setup_id || "");
    const chosen = data.setups.find((v) => v.id === s?.training_setup_id);
    if (chosen) {
      setEnv(chosen.environment);
      setDisc(chosen.discipline);
    } else if (s?.indoor != null) setEnv(s.indoor ? "indoor" : "outdoor");
    setObs((old) => old.map((x) => ({ ...x, mode: "manual", recording: "" })));
    setConfirmed(false);
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const observations = obs.map((o) =>
      o.mode === "manual"
        ? {
            power_source_id: o.device,
            mode: o.mode,
            power20_w: Number(o.p20),
            ...(protocol === "udt26-v1"
              ? {
                  power5_w: Number(o.p5),
                  preload_kj: Number(o.work),
                  preload_s: Number(o.preload),
                  recovery_s: Number(o.recovery),
                  work_before20_kj: optional(o.work20),
                }
              : {}),
          }
        : {
            power_source_id: o.device,
            mode: o.mode,
            source_activity_id: o.recording,
            twenty_start_s: Number(o.twenty),
            ...(protocol === "udt26-v1"
              ? {
                  preload_start_s: Number(o.start),
                  five_start_s: Number(o.five),
                }
              : {}),
          },
    );
    submit({
      athlete_id: athlete,
      protocol,
      environment: env,
      discipline: disc,
      tested_at: linked ? null : new Date(String(f.get("date"))).toISOString(),
      canonical_session_id: linked || null,
      training_setup_id: setup || null,
      body_mass_kg: optional(mass),
      source_confirmed: confirmed,
      protocol_completed: completed,
      comparable_conditions: conditions,
      heat,
      notes: String(f.get("notes") || "") || null,
      observations,
    });
  }
  const input = (
    i: number,
    key: keyof Obs,
    label: string,
    min = 1,
    max = 604800,
    step = "1",
    required = true,
  ) => (
    <label>
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        required={required}
        value={obs[i][key]}
        onChange={(e) => patch(i, key, e.target.value)}
      />
    </label>
  );
  return (
    <form className="labForm" onSubmit={save}>
      <fieldset disabled={busy}>
        <div className="labFormGrid">
          <label>
            Protokół
            <select
              value={protocol}
              onChange={(e) => {
                setProtocol(e.target.value as Protocol);
                setConfirmed(false);
                setCompleted(false);
                setConditions(false);
              }}
            >
              <option value="ftp20-v1">FTP · test 20 min</option>
              <option value="udt26-v1">UDT-26 · po narastającej pracy</option>
            </select>
          </label>
          <label>
            Środowisko
            <select
              value={env}
              disabled={!!session?.training_setup_id || session?.indoor != null}
              onChange={(e) => {
                setEnv(e.target.value);
                setSetup("");
                setObs([blank()]);
                setConfirmed(false);
              }}
            >
              <option value="indoor">Indoor</option>
              <option value="outdoor">Outdoor</option>
            </select>
          </label>
          <label>
            Dyscyplina
            <select
              value={disc}
              disabled={!!session?.training_setup_id}
              onChange={(e) => {
                setDisc(e.target.value);
                setSetup("");
                setConfirmed(false);
              }}
            >
              <option value="road">Szosa</option>
              <option value="gravel">Gravel</option>
              <option value="mtb">MTB</option>
            </select>
          </label>
          <label>
            Powiąż z treningiem
            <select value={linked} onChange={(e) => link(e.target.value)}>
              <option value="">Wpis bez sesji</option>
              {data.sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {polDate(s.start_at)} · {s.name} · {duration(s.duration_s)}
                </option>
              ))}
            </select>
          </label>
          {!linked && (
            <label>
              Data i czas wykonania
              <input
                name="date"
                type="datetime-local"
                defaultValue={nowLocal()}
                required
                max={nowLocal()}
              />
            </label>
          )}
          <label>
            Konfiguracja treningowa
            <select
              value={setup}
              disabled={!!session?.training_setup_id}
              onChange={(e) => {
                setSetup(e.target.value);
                setConfirmed(false);
              }}
            >
              <option value="">Nie przypisano</option>
              {setups.map((s) => (
                <option value={s.id} key={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Masa w dniu testu (kg)
            {protocol === "ftp20-v1" ? " · opcjonalnie" : ""}
            <input
              value={mass}
              onChange={(e) => setMass(e.target.value)}
              type="number"
              min="25"
              max="300"
              step="0.1"
              required={protocol === "udt26-v1"}
            />
          </label>
        </div>
        {protocol === "ftp20-v1" ? (
          <p className="labInfo">
            Wprowadź średnią moc rzeczywistego 20-minutowego wysiłku
            maksymalnego po przygotowaniu zgodnym z ustalonym protokołem. Tylko
            potwierdzony, wypoczęty test w porównywalnych warunkach daje
            orientacyjny szacunek 95% mocy 20 min. Nie jest to pomiar MLSS.
          </p>
        ) : (
          <div className="labInfo">
            <strong>UDT-26 · protokół projektu</strong>
            <p>
              Zmierzona praca wytrzymałościowa 26 kJ/kg przed odcinkiem 5 min,
              następnie zapisana przerwa i odcinek 20 min. Dla porównań zachowaj
              tę samą intensywność wstępną, warunki i przerwę. Nie przeliczamy
              wyniku na FTP.
            </p>
            {Number(mass) >= 25 && Number(mass) <= 300 && (
              <strong>Cel pracy: {value(Number(mass) * 26, "kJ", 1)}</strong>
            )}
          </div>
        )}
        {obs.map((o, i) => (
          <div className="labObservation" key={i}>
            <div className="labHeading">
              <strong>Pomiar {i + 1}</strong>
              {obs.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    setObs((old) => old.filter((_, j) => i !== j));
                    setConfirmed(false);
                  }}
                >
                  Usuń
                </button>
              )}
            </div>
            <div className="labFormGrid">
              <label>
                Faktyczne źródło mocy
                <select
                  required
                  value={o.device}
                  onChange={(e) => patch(i, "device", e.target.value)}
                >
                  <option value="">Wybierz miernik</option>
                  {available.map((d) => (
                    <option
                      value={d.id}
                      key={d.id}
                      disabled={obs.some(
                        (v, j) => j !== i && v.device === d.id,
                      )}
                    >
                      {d.name}
                      {!d.active ? " (nieaktywny)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Źródło danych
                <select
                  value={o.mode}
                  onChange={(e) => patch(i, "mode", e.target.value)}
                >
                  <option value="manual">Ręczny odczyt</option>
                  <option
                    value="streams"
                    disabled={!session?.recordings.length}
                  >
                    Przebieg Intervals.icu
                  </option>
                </select>
              </label>
              {o.mode === "manual" ? (
                <>
                  {input(i, "p20", "Średnia moc 20 min (W)", 1, 3000, "0.1")}
                  {protocol === "udt26-v1" && (
                    <>
                      {input(i, "p5", "Średnia moc 5 min (W)", 1, 3000, "0.1")}
                      {input(
                        i,
                        "work",
                        "Praca przed 5 min (kJ)",
                        1,
                        100000,
                        "0.1",
                      )}
                      {input(i, "preload", "Czas pracy wstępnej (s)")}
                      {input(i, "recovery", "Przerwa 5 → 20 min (s)")}
                      {input(
                        i,
                        "work20",
                        "Praca przed 20 min (kJ), opcjonalnie",
                        1,
                        100000,
                        "0.1",
                        false,
                      )}
                    </>
                  )}
                </>
              ) : (
                <>
                  <label>
                    Konkretny zapis
                    <select
                      required
                      value={o.recording}
                      onChange={(e) => patch(i, "recording", e.target.value)}
                    >
                      <option value="">Wybierz zapis</option>
                      {session?.recordings.map((r) => (
                        <option value={r.id} key={r.id}>
                          {r.recording_source || "Nieznane źródło"} ·{" "}
                          {r.name || "Trening"}
                        </option>
                      ))}
                    </select>
                  </label>
                  {protocol === "udt26-v1" && (
                    <>
                      {input(
                        i,
                        "start",
                        "Początek pracy wstępnej (s od startu zapisu)",
                        0,
                      )}
                      {input(
                        i,
                        "five",
                        "Początek 5 min (s od startu zapisu)",
                        0,
                      )}
                    </>
                  )}
                  {input(
                    i,
                    "twenty",
                    "Początek 20 min (s od startu zapisu)",
                    0,
                  )}
                </>
              )}
            </div>
            {o.mode === "streams" && (
              <small>
                Liczone wyłącznie z jednej wybranej osi czasu i pełnych próbek
                mocy. Podaj prawdziwe początki odcinków, aplikacja nie
                rozpoznaje wysiłku maksymalnego automatycznie.
              </small>
            )}
          </div>
        ))}
        <button
          type="button"
          onClick={() => {
            setObs((old) => [...old, blank()]);
            setConfirmed(false);
          }}
          disabled={obs.length >= 3 || obs.length >= available.length}
        >
          + Dodaj drugie źródło pomiaru
        </button>
        <label className="labCheck">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            required
          />{" "}
          Potwierdzam źródło mocy oraz rzeczywiste odcinki pomiarowe.
        </label>
        <label className="labCheck">
          <input
            type="checkbox"
            checked={completed}
            onChange={(e) => setCompleted(e.target.checked)}
          />{" "}
          Test ukończony zgodnie z protokołem, z zamierzonym wysiłkiem
          maksymalnym.
        </label>
        <label className="labCheck">
          <input
            type="checkbox"
            checked={conditions}
            onChange={(e) => setConditions(e.target.checked)}
          />{" "}
          Przygotowanie, regeneracja, chłodzenie i warunki zgodne ze standardem
          testu.
        </label>
        <label className="labCheck">
          <input
            type="checkbox"
            checked={heat}
            onChange={(e) => setHeat(e.target.checked)}
          />{" "}
          Test wykonano w trakcie ekspozycji cieplnej.
        </label>
        <label>
          Uwagi do testu
          <textarea
            name="notes"
            rows={2}
            maxLength={1500}
            placeholder="Przygotowanie, warunki, żywienie lub ograniczenia wykonania."
          />
        </label>
        <button
          className="primary"
          disabled={!athlete || !confirmed || busy || !available.length}
        >
          {busy ? "Zapisywanie…" : "Zapisz zmierzony wynik"}
        </button>
        {!athlete && (
          <p className="labMuted">
            Podgląd formularza. Zapis danych wymaga własnego profilu.
          </p>
        )}
      </fieldset>
    </form>
  );
}

function ResultCard({ r, withdraw }: { r: Result; withdraw?: () => void }) {
  const c = r.comparison;
  return (
    <article className="labResult">
      <div className="labHeading">
        <div>
          <strong>
            {protocolName(r.protocol)} · {r.device}
          </strong>
          <small>
            {polDate(r.day)} · {ctxLabel(r.environment, r.discipline)}
            {r.block ? " · " + r.block : ""}
          </small>
        </div>
        <span className={"labStatus " + (r.eligible ? "ok" : "caution")}>
          {r.voided
            ? "Wycofany"
            : r.eligible
              ? "Warunki potwierdzone"
              : "Opisowo"}
        </span>
      </div>
      <div className="labNumbers">
        {r.power20_w != null ? (
          <div>
            <small>20 min</small>
            <strong>{value(r.power20_w, "W", 1)}</strong>
            {r.power20_wkg != null && (
              <small>{value(r.power20_wkg, "W/kg", 2)}</small>
            )}
          </div>
        ) : (
          <div>
            <small>Zmierzona moc</small>
            <strong>{value(r.observed_w, "W", 1)}</strong>
            <small>
              {r.measurement_window_s
                ? duration(r.measurement_window_s)
                : "Nieznane okno"}
            </small>
          </div>
        )}
        {r.protocol === "udt26-v1" ? (
          <>
            <div>
              <small>5 min po pracy</small>
              <strong>{value(r.power5_w ?? null, "W", 1)}</strong>
              {r.power5_wkg != null && (
                <small>{value(r.power5_wkg, "W/kg", 2)}</small>
              )}
            </div>
            <div>
              <small>Praca przed 5 min</small>
              <strong>{value(r.preload_kj_kg ?? null, "kJ/kg", 2)}</strong>
              <small>
                {value(r.preload_kj ?? null, "kJ")} · cel{" "}
                {value(r.target_preload_kj ?? null, "kJ")}
              </small>
            </div>
          </>
        ) : (
          <div>
            <small>{r.capture ? "Szacunek FTP" : "Zapisany FTP"}</small>
            <strong>{value(r.estimated_ftp_w ?? null, "W", 1)}</strong>
            <small>
              {r.capture ? "Nie jest jeszcze progiem" : "Wcześniejszy zapis"}
            </small>
          </div>
        )}
        {c && (
          <div>
            <small>Zmiana 20 min</small>
            <strong>{signed(c.power20_delta_w, "W")}</strong>
            <small>{signed(c.power20_delta_pct, "%")}</small>
          </div>
        )}
      </div>
      {r.protocol === "udt26-v1" && (
        <p className="labMuted">
          Praca wstępna {duration(r.preload_s ?? null)} · przerwa{" "}
          {duration(r.recovery_s ?? null)}
          {r.work_before20_kj != null
            ? " · praca przed 20 min " + value(r.work_before20_kj, "kJ")
            : ""}
          .
        </p>
      )}
      {c ? (
        <p className="labComparison">
          Porównanie z {polDate(c.previous_day)}
          {c.previous_block ? " (" + c.previous_block + ")" : ""}.{" "}
          {c.power5_delta_w != null
            ? "5 min: " +
              signed(c.power5_delta_w, "W") +
              " (" +
              signed(c.power5_delta_pct, "%") +
              "). "
            : ""}
          {!c.setup_known ? "Konfiguracja obu testów nieprzypisana. " : ""}
          Różnica nie przesądza o przyczynie zmiany.
        </p>
      ) : (
        <p className="labMuted">
          Brak wcześniejszego wyniku spełniającego warunki porównania.
        </p>
      )}
      {!r.eligible && (
        <p className="labMuted">
          {r.reasons.map((k) => reason[k] || k).join(" · ")}
        </p>
      )}
      <small>
        {r.mode === "streams"
          ? "Obliczone z przebiegu, źródło potwierdzone"
          : r.mode === "manual"
            ? "Ręczny odczyt potwierdzony przez zawodnika"
            : "Dane archiwalne"}
      </small>
      {r.voided && r.void_reason && (
        <p className="labMuted">Powód wycofania: {r.void_reason}</p>
      )}
      {withdraw && !r.voided && r.capture && (
        <button className="labWithdraw" onClick={withdraw}>
          Wycofaj błędny test
        </button>
      )}
    </article>
  );
}
export function TestLab({
  athlete,
  visible,
  dirty,
  onChanged,
  coach,
}: {
  athlete: string;
  visible: boolean;
  dirty: boolean;
  onChanged: () => void;
  coach: () => void;
}) {
  const [data, setData] = useState<Lab | null>(null),
    [busy, setBusy] = useState(false),
    [note, setNote] = useState(""),
    [form, setForm] = useState(false);
  const [env, setEnv] = useState("all"),
    [protocol, setProtocol] = useState("all");
  const [category, setCategory] = useState("power_meter");
  const demo = useRef<Lab>(demoData());
  useEffect(() => {
    if (!visible) return;
    let active = true;
    setNote("");
    if (!athlete) {
      setData(demo.current);
      return;
    }
    setData(null);
    api<Lab>("test-lab?athlete_id=" + athlete)
      .then((x) => {
        if (active) setData(x);
      })
      .catch((e) => {
        if (active) setNote(message(e));
      });
    return () => {
      active = false;
    };
  }, [visible, athlete]);
  async function reload() {
    setData(
      athlete ? await api<Lab>("test-lab?athlete_id=" + athlete) : demo.current,
    );
    onChanged();
  }
  async function execute(fn: () => Promise<unknown>, done?: string) {
    if (busy) return;
    setBusy(true);
    setNote("");
    try {
      await fn();
      await reload();
      if (done) setNote(done);
    } catch (e) {
      setNote(message(e));
    } finally {
      setBusy(false);
    }
  }
  function register(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    execute(
      () =>
        api("cycling/equipment/devices", "POST", {
          athlete_id: athlete,
          name: String(f.get("name")),
          category,
          mobility: f.get("mobility"),
          capabilities: { power_measurement: true },
        }),
      "Źródło mocy dodane.",
    );
  }
  function createProposal(c: Candidate) {
    if (!athlete) {
      demo.current = {
        ...demo.current,
        proposals: [
          {
            id: "demo-proposal-" + Date.now(),
            power_source: demoDevices.find((x) => x.id === c.device_id)!,
            source_performance_test: {
              id: c.test_id,
              tested_at: c.day,
              protocol: "ftp20-v1",
            },
            baseline_ftp_w: c.current_ftp_w,
            proposed_ftp_w: c.proposed_ftp_w,
            status: "pending",
            environment: c.environment,
            discipline: c.discipline,
          },
          ...demo.current.proposals,
        ],
      };
      setData(demo.current);
      setNote("Propozycja przykładowa – nie zmienia danych.");
      return;
    }
    execute(
      () =>
        api("test-lab/proposals", "POST", {
          athlete_id: athlete,
          test_id: c.test_id,
          power_source_id: c.device_id,
        }),
      "Propozycja zapisana. Wymaga Twojej decyzji.",
    );
  }
  function withdraw(r: Result) {
    const why = window.prompt(
      "Powód wycofania błędnego testu (wynik zniknie z analizy, historia pozostanie).",
    );
    if (!why?.trim()) return;
    if (!window.confirm("Wycofać cały test ze wszystkimi źródłami pomiaru?"))
      return;
    execute(
      () =>
        api("test-lab/results/" + r.test_id, "POST", {
          athlete_id: athlete,
          reason: why.trim(),
          confirmed: true,
        }),
      "Test wycofany. Możesz wprowadzić poprawny wynik.",
    );
  }
  function decide(p: Proposal, action: "approve" | "reject") {
    if (
      !window.confirm(
        action === "approve"
          ? "Zatwierdzić " +
              p.proposed_ftp_w +
              " W dla " +
              p.power_source.name +
              "? Zmiana obowiązuje od teraz."
          : "Odrzucić propozycję FTP?",
      )
    )
      return;
    if (!athlete) {
      demo.current = {
        ...demo.current,
        proposals: demo.current.proposals.map((x) =>
          x.id === p.id
            ? { ...x, status: action === "approve" ? "approved" : "rejected" }
            : x,
        ),
        candidates:
          action === "approve"
            ? demo.current.candidates.map((c) =>
                c.test_id === p.source_performance_test.id
                  ? {
                      ...c,
                      current_ftp_w: c.proposed_ftp_w,
                      delta_w: 0,
                      status: "no_change",
                    }
                  : c,
              )
            : demo.current.candidates,
      };
      setData(demo.current);
      setNote("Decyzja przykładowa, tylko w podglądzie.");
      return;
    }
    execute(
      () =>
        api("test-lab/proposals/" + p.id, "POST", {
          athlete_id: athlete,
          action,
          confirmed: true,
        }),
      action === "approve"
        ? "Zatwierdzono nową wersję FTP od teraz."
        : "Odrzucono propozycję.",
    );
  }
  if (!visible) return null;
  return (
    <section className="lab">
      <div className="labPageHead">
        <div>
          <h2>Testy i progres</h2>
          <p>Wyniki kontrolne, decyzje o intensywności i kolejnym teście.</p>
        </div>
        <button className="primary" onClick={() => setForm(!form)}>
          {form ? "Zamknij formularz" : "+ Dodaj wynik"}
        </button>
      </div>
      {!athlete && (
        <p className="labInfo">
          Przykładowe wyniki i decyzje – nie są danymi Twojego profilu.
        </p>
      )}
      {note && (
        <p role="status" className="labInfo">
          {note}
        </p>
      )}
      {!data ? (
        <p>{note ? "Nie udało się pobrać danych." : "Pobieranie wyników…"}</p>
      ) : (
        <>
          {form && (
            <div className="labSection">
              <h3>Rejestracja testu</h3>
              <details
                open={data.devices.length === 0 || undefined}
                className="labDevice"
              >
                <summary>Dodaj źródło mocy</summary>
                <form onSubmit={register}>
                  <div className="labFormGrid">
                    <label>
                      Nazwa urządzenia
                      <input
                        name="name"
                        required
                        maxLength={200}
                        placeholder="Np. miernik korby, trenażer"
                      />
                    </label>
                    <label>
                      Typ
                      <select
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                      >
                        <option value="power_meter">Miernik mocy</option>
                        <option value="trainer">
                          Trenażer z pomiarem mocy
                        </option>
                      </select>
                    </label>
                    <label>
                      Mobilność
                      <select name="mobility">
                        <option value="movable">Przenośny</option>
                        <option value="fixed">Stały</option>
                        <option value="shared">Współdzielony</option>
                      </select>
                    </label>
                  </div>
                  <button disabled={!athlete || busy || dirty}>
                    Dodaj urządzenie
                  </button>
                </form>
              </details>
              {data.devices.length === 0 && (
                <p>Najpierw zarejestruj faktyczne źródło mocy.</p>
              )}
              <CaptureForm
                data={data}
                athlete={athlete}
                busy={busy || dirty}
                submit={(v) =>
                  execute(async () => {
                    await api("test-lab/results", "POST", v);
                    setForm(false);
                  }, "Wynik zapisany. Trener uwzględni go przy kolejnej analizie.")
                }
              />
            </div>
          )}
          <div className="labSection">
            <div className="labHeading">
              <div>
                <h3>Decyzja trenerska · kolejny test</h3>
                <p className="labMuted">
                  Sygnały do oceny, nie automatyczny termin ani ocena gotowości.
                </p>
              </div>
              <button onClick={coach}>Omów z trenerem</button>
            </div>
            {data.recommendations.length ? (
              <div className="labSignals">
                {data.recommendations.map((s, i) => (
                  <div className="labSignal" key={i}>
                    <span
                      className={
                        "labStatus " +
                        (s.status === "recent" ? "ok" : "caution")
                      }
                    >
                      {signalLabels[s.status] || s.status}
                    </span>
                    <strong>
                      {protocolName(s.protocol)} · {s.device}
                    </strong>
                    <small>
                      {ctxLabel(s.environment, s.discipline)} ·{" "}
                      {s.age_days === null
                        ? "brak wyniku"
                        : s.age_days + " dni od testu"}
                    </small>
                    {s.status !== "recent" && s.cautions.length > 0 && (
                      <small>
                        {s.cautions
                          .map((x) => cautionLabels[x] || x)
                          .join(" · ")}
                      </small>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p>
                Brak zidentyfikowanego kontekstu testowego. Zarejestruj miernik
                i pierwszy wynik lub istniejący profil FTP.
              </p>
            )}
            <small>
              Przypomnienia projektowe po 42 dniach dla FTP20 i po 56 dla
              UDT-26. Trener może odroczyć test, uwzględniając cel, etap, starty
              i regenerację.
            </small>
          </div>
          <div className="labSection">
            <h3>FTP i strefy · decyzja zawodnika</h3>
            {!data.candidates.length && !data.proposals.length && (
              <p>
                Nie ma aktualnej propozycji z potwierdzonego FTP20. Wynik UDT-26
                nie zmienia FTP.
              </p>
            )}
            {data.candidates.map((c) => {
              const pending = data.proposals.some(
                (p) =>
                  p.status === "pending" &&
                  p.source_performance_test.id === c.test_id &&
                  p.power_source.id === c.device_id,
              );
              return (
                <div key={c.test_id + c.device_id} className="labCandidate">
                  <div className="labHeading">
                    <div>
                      <strong>
                        {c.device} · {ctxLabel(c.environment, c.discipline)}
                      </strong>
                      <small>
                        Test {polDate(c.day)} · szacunek 20 min × 0,95
                      </small>
                    </div>
                    <span className="labStatus">
                      {c.status === "no_change"
                        ? "Bez istotnej zmiany"
                        : c.status === "custom_zones_review"
                          ? "Wymaga przeglądu stref"
                          : "Do rozpatrzenia"}
                    </span>
                  </div>
                  <div className="labFtp">
                    <div>
                      <small>FTP tego miernika</small>
                      <strong>{value(c.current_ftp_w, "W", 1)}</strong>
                    </div>
                    <span>→</span>
                    <div>
                      <small>Proponowane FTP</small>
                      <strong>{value(c.proposed_ftp_w, "W", 1)}</strong>
                    </div>
                    <div>
                      <small>Zmiana</small>
                      <strong>{signed(c.delta_w, "W")}</strong>
                    </div>
                  </div>
                  <div className="labTargetGrid">
                    {[60, 75, 90, 100].map((n) => (
                      <div key={n}>
                        <small>{n}% FTP</small>
                        <strong>
                          {value((c.proposed_ftp_w * n) / 100, "W")}
                        </strong>
                      </div>
                    ))}
                  </div>
                  <small>
                    Przykładowe cele mocy po zatwierdzeniu. Nie zmieniamy progu
                    tętna ani historii.
                  </small>
                  {c.status === "custom_zones_review" && (
                    <p className="labMuted">
                      Ten profil zawiera ręcznie ustalone strefy mocy. Najpierw
                      omów ich zmianę z trenerem; nie można ich automatycznie
                      zastąpić.
                    </p>
                  )}
                  {c.status === "review_required" && !pending && (
                    <button
                      disabled={busy || dirty}
                      onClick={() => createProposal(c)}
                    >
                      Utwórz propozycję zmiany
                    </button>
                  )}
                </div>
              );
            })}
            {data.proposals.map((p) => (
              <div key={p.id} className="labProposal">
                <div>
                  <strong>
                    {p.power_source.name} · {value(p.baseline_ftp_w, "W", 1)} →{" "}
                    {value(p.proposed_ftp_w, "W", 1)}
                  </strong>
                  <small>
                    {ctxLabel(p.environment, p.discipline)} ·{" "}
                    {(
                      {
                        pending: "Oczekuje na decyzję",
                        approved: "Zatwierdzono",
                        rejected: "Odrzucono",
                        superseded: "Nieaktualna",
                      } as Record<string, string>
                    )[p.status] || p.status}
                  </small>
                </div>
                {p.status === "pending" && (
                  <div className="labActions">
                    <button
                      disabled={busy || dirty}
                      onClick={() => decide(p, "reject")}
                    >
                      Odrzuć
                    </button>
                    <button
                      className="primary"
                      disabled={busy || dirty}
                      onClick={() => decide(p, "approve")}
                    >
                      Zatwierdź FTP
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="labSection">
            <div className="labHeading">
              <h3>Historia wyników</h3>
              <div className="labActions">
                <select
                  aria-label="Filtr środowiska"
                  value={env}
                  onChange={(e) => setEnv(e.target.value)}
                >
                  <option value="all">Wszystkie środowiska</option>
                  <option value="indoor">Indoor</option>
                  <option value="outdoor">Outdoor</option>
                </select>
                <select
                  aria-label="Filtr protokołu"
                  value={protocol}
                  onChange={(e) => setProtocol(e.target.value)}
                >
                  <option value="all">Wszystkie testy</option>
                  <option value="ftp20-v1">FTP 20 min</option>
                  <option value="udt26-v1">UDT-26</option>
                </select>
              </div>
            </div>
            {data.history
              .filter(
                (r) =>
                  (env === "all" || env === r.environment) &&
                  (protocol === "all" || protocol === r.protocol),
              )
              .map((r) => (
                <ResultCard
                  key={r.test_id + r.device_id}
                  r={r}
                  withdraw={
                    athlete && !busy && !dirty ? () => withdraw(r) : undefined
                  }
                />
              ))}
            {!data.history.some(
              (r) =>
                (env === "all" || env === r.environment) &&
                (protocol === "all" || protocol === r.protocol),
            ) && <p>Brak wyników w tym widoku.</p>}
          </div>
        </>
      )}
    </section>
  );
}
