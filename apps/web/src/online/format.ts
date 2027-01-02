import type { MetarWind, RunwayWindComponents, WindComponents } from "@simplate/providers";

/** Age, time and wind text for the weather rows. Plain text in, plain text out. */

/** "8 seconds", "12 minutes", "2 h 5 min", "3 days". Seconds below a minute, then the two largest units. */
export function formatAge(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  if (s < 60) return s === 1 ? "1 second" : `${s} seconds`;
  const minutes = Math.floor(s / 60);
  if (minutes < 60) return minutes === 1 ? "1 minute" : `${minutes} minutes`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest === 0 ? (hours === 1 ? "1 hour" : `${hours} hours`) : `${hours} h ${rest} min`;
  }
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day" : `${days} days`;
}

const DAY_MONTH = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** Observation time as UTC, for example "0530Z". A report from another UTC day than `now` adds its date. */
export function formatObserved(observedAt: number, now: number): string {
  const d = new Date(observedAt);
  const time = `${String(d.getUTCHours()).padStart(2, "0")}${String(d.getUTCMinutes()).padStart(2, "0")}Z`;
  const sameDay = new Date(now).toISOString().slice(0, 10) === d.toISOString().slice(0, 10);
  return sameDay ? time : `${time} ${DAY_MONTH.format(d)}`;
}

const round = (value: number) => Math.round(value);

/** "160°T 12 kt gusting 18 kt", "Variable 3 kt" or "Calm". METAR wind is referenced to true north. */
export function formatWind(wind: MetarWind): string {
  if (wind.speedKt === 0) return "Calm";
  const gust = wind.gustKt !== null && wind.gustKt > wind.speedKt ? ` gusting ${round(wind.gustKt)} kt` : "";
  if (wind.directionDeg === null) return `Variable ${round(wind.speedKt)} kt${gust}`;
  const degrees = round(wind.directionDeg);
  const direction = String(degrees === 0 ? 360 : degrees).padStart(3, "0");
  return `${direction}°${wind.reference === "true" ? "T" : "M"} ${round(wind.speedKt)} kt${gust}`;
}

function componentsText(c: WindComponents): string {
  const head = round(c.headwindKt);
  const headText = head < 0 ? `Tailwind ${-head} kt` : `Headwind ${head} kt`;
  const cross = round(c.crosswindKt);
  const crossText = cross === 0 || c.crosswindFrom === null ? "Crosswind 0 kt" : `Crosswind ${cross} kt from the ${c.crosswindFrom}`;
  return `${headText}, ${crossText}`;
}

/** Runway wind as text. Gust components are added when the report has a gust. */
export function formatRunwayWind(components: RunwayWindComponents): { steady: string; gust: string | null } {
  return { steady: componentsText(components.steady), gust: components.gust === null ? null : componentsText(components.gust) };
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-AU").format(value);
}
