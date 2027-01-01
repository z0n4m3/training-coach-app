import demoQuality from "./quality-sample.json";
export type Profile = { athlete_id: string; display_name: string };
export type Feedback = {
  rpe: number | null;
  leg_fatigue: number | null;
  comment: string | null;
};
export type Session = {
  id: string;
  sport: string;
  indoor: boolean | null;
  start_at: string;
  duration_s: number | null;
  distance_m: number | null;
  elevation_m: number | null;
  avg_power_w: number | null;
  normalized_power_w: number | null;
  avg_hr_bpm: number | null;
  avg_cadence_rpm: number | null;
  work_kj: number | null;
  training_load: number | null;
};
export type Detail = Session & {
  analysis?: import("./coach").Analysis;
  quality?: import("./quality").Quality;
  feedback: Feedback | null;
  sources: { sport?: string; name: string; recording_source: string }[];
};

export async function api<T>(
  url: string,
  method = "GET",
  data?: unknown,
): Promise<T> {
  if (typeof window !== "undefined" && location.protocol === "file:") {
    if (method === "GET" && url === "dev/athletes") return [] as T;
    throw Error("Podgląd offline. Uruchom aplikację, aby utworzyć profil.");
  }
  const res = await fetch("/api/" + url, {
    method,
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) {
    const detail = (await res.json().catch(() => ({})))?.detail;
    if (detail === "INTERVALS_API_KEY is not configured")
      throw Error(
        "Uzupełnij INTERVALS_API_KEY w pliku .env i uruchom ponownie API.",
      );
    if (detail === "Intervals account is not assigned to this local profile")
      throw Error("Przypisz INTERVALS_LOCAL_ATHLETE_ID do właściwego profilu.");
    if (detail === "Intervals authorization failed")
      throw Error("Intervals.icu odrzuciło klucz lub identyfikator konta.");
    if (detail === "Intervals timeout")
      throw Error(
        "Upłynął czas oczekiwania na Intervals.icu. Sprawdź stan importu.",
      );
    throw Error(
      "Operacja nie powiodła się (HTTP " +
        res.status +
        "). Sprawdź połączenie z API i konfigurację profilu.",
    );
  }
  return res.json();
}
export const message = (e: unknown) =>
  e instanceof TypeError
    ? "Nie udało się połączyć z serwerem."
    : e instanceof Error
      ? e.message
      : "Błąd połączenia.";
export function shift(date: Date, n: number) {
  const result = new Date(date);
  result.setDate(result.getDate() + n);
  return result;
}
export function monday() {
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return shift(now, -((now.getDay() + 6) % 7));
}
export function duration(seconds: number | null) {
  if (seconds == null) return "—";
  const m = Math.round(seconds / 60);
  return Math.floor(m / 60) + " h " + String(m % 60).padStart(2, "0") + " min";
}
export const value = (n: number | null, unit: string, digits = 0) =>
  n == null
    ? "—"
    : n.toLocaleString("pl-PL", { maximumFractionDigits: digits }) + " " + unit;
export function sport(s: Pick<Session, "sport" | "indoor">) {
  const names: Record<string, string> = {
    GravelRide: "Gravel",
    MountainBikeRide: "MTB",
    VirtualRide: "Jazda wirtualna",
    RoadRide: "Szosa",
    Swim: "Pływanie",
    Walk: "Spacer",
    Hike: "Wędrówka",
    Yoga: "Joga",
  };
  if (names[s.sport]) return names[s.sport];
  if (/ride|cycling|bike/i.test(s.sport))
    return s.indoor ? "Trenażer" : "Rower";
  if (/strength|weight|gym/i.test(s.sport)) return "Trening siłowy";
  if (/run/i.test(s.sport)) return "Bieg";
  return s.sport;
}
export const dateLabel = (d: Date) =>
  d.toLocaleDateString("pl-PL", { day: "numeric", month: "short" });
export function demo(start: Date): Detail[] {
  return [
    [5, 110, 184, 138, 84],
    [4, 50, 148, 121, 88],
    [2, 75, 211, 154, 92],
    [0, 60, 159, 128, 87],
  ].map(([day, min, power, hr, rpm], i) => {
    const time = shift(start, day);
    time.setHours(9, 30);
    return {
      id: "demo" + i,
      sport: "Ride",
      start_at: time.toISOString(),
      indoor: i !== 0,
      duration_s: min * 60,
      distance_m: min * 490,
      elevation_m: i === 0 ? 620 : null,
      avg_power_w: demoQuality[i].channels.watts.average,
      normalized_power_w: demoQuality[i].sample_np_w,
      avg_hr_bpm: demoQuality[i].channels.heartrate.average,
      avg_cadence_rpm: demoQuality[i].channels.cadence.average,
      work_kj: (min * 60 * demoQuality[i].channels.watts.average) / 1000,
      training_load: [89, 29, 92, 42][i],
      feedback:
        i === 2
          ? {
              rpe: 7,
              leg_fatigue: 4,
              comment: "Ostatnie powtórzenie kosztowało najwięcej.",
            }
          : null,
      quality: demoQuality[i],
      sources: [
        {
          name: [
            "Wytrzymałość",
            "Rozjazd",
            "Tempo 3 × 12 min",
            "Spokojny tlen",
          ][i],
          recording_source: i ? "MyWhoosh" : "Garmin",
        },
      ],
    };
  });
}
