import type { Plan } from "./calendar";
import type { Detail, Feedback } from "./journal";
import { targetText } from "./editor";
type Metric = {
  status: string;
  actual: number | null;
  target: { min: number; max: number };
};
export type Analysis = {
  planned_session_id: string;
  evidence: {
    stimulus_assessment?: { status: string; power?: Metric; hr?: Metric };
  };
};
function metric(label: string, m?: Metric) {
  if (!m || m.actual == null)
    return label + " — brakuje pomiaru lub profilu odniesienia.";
  return (
    label +
    " " +
    m.actual +
    "% · " +
    (m.status === "aligned"
      ? "w zakresie"
      : m.status === "below_target"
        ? "poniżej celu"
        : "powyżej celu") +
    " (" +
    m.target.min +
    "–" +
    m.target.max +
    "%)."
  );
}
export function Coach({
  item,
  plan,
  feedback,
}: {
  item: Detail;
  plan?: Plan;
  feedback: Feedback | null;
}) {
  const planned = plan?.planned_duration_s;
  const actual = item.duration_s;
  const ratio = planned && actual != null ? actual / planned : null;
  const structure = plan?.workout_structure;
  const stimulus =
    item.analysis?.planned_session_id === plan?.id
      ? item.analysis?.evidence.stimulus_assessment
      : undefined;
  const intervals =
    structure?.type === "intervals" ||
    structure?.steps?.length ||
    stimulus?.status === "interval_analysis_required";
  const target = plan?.targets;
  const rpe = feedback?.rpe;
  const r = target?.rpe;
  const heavy = feedback?.leg_fatigue != null && feedback.leg_fatigue >= 4;
  const harder = rpe != null && r && rpe > r.max;
  const short = ratio != null && ratio < 0.9;
  const question =
    harder || heavy
      ? "Co podniosło odczuwany wysiłek? Zapisz, czy ograniczeniem były nogi, oddech czy warunki."
      : intervals
        ? "Czy ostatnie powtórzenie udało się utrzymać w zadanym zakresie?"
        : short
          ? "Co skróciło trening — brak czasu czy narastające zmęczenie?"
          : !plan
            ? "Czy to była dodatkowa jazda, czy zamiennik zaplanowanej sesji?"
            : rpe == null
              ? "Uzupełnij RPE, żeby porównać odczucia z obciążeniem."
              : "Zapisz, co wpłynęło na przebieg treningu.";
  return (
    <aside className="coach">
      <small>Wnioski z sesji</small>
      <h3>
        {!plan
          ? "Bez planu w tym tygodniu"
          : ratio == null
            ? "Brak porównania czasu"
            : short
              ? "Trening skrócony"
              : ratio > 1.1
                ? "Trening wydłużony"
                : "Czas w granicach planu"}
      </h3>
      {ratio != null && (
        <p>
          {Math.round(actual! / 60)} z {Math.round(planned! / 60)} min ·{" "}
          {Math.round(ratio * 100)}% czasu
        </p>
      )}
      {plan && (
        <p>
          {intervals ? (
            "Ocena odcinków znajduje się poniżej, w jakości treningu. Średnia z sesji nie wystarczy."
          ) : (
            <>
              {target?.power && metric("Moc względem FTP", stimulus?.power)}{" "}
              {target?.hr && metric("Tętno względem progu", stimulus?.hr)}{" "}
              {!target?.hr &&
                !target?.power &&
                "Bez celu mocy lub tętna nie oceniam intensywności."}
            </>
          )}
        </p>
      )}
      {target?.cadence?.mode === "range" && (
        <p>Cel kadencji wymaga próbek z właściwego odcinka.</p>
      )}
      {targetText(target) && <p>Cel sesji · {targetText(target)}</p>}
      {rpe != null && (
        <p>
          RPE {rpe}
          {r
            ? harder
              ? " · powyżej celu"
              : rpe < r.min
                ? " · poniżej celu"
                : " · w zakresie"
            : ""}
        </p>
      )}
      {heavy && <p>Duże zmęczenie nóg · {feedback?.leg_fatigue}/5</p>}
      <strong>{question}</strong>
    </aside>
  );
}
