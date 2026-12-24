// When something happened, in words: short where many are read down a column, whole where one is looked at.

/** The locale dates are written in: the interface's language, or the system's own way of writing English. */
function written(locale: string): string | undefined {
  return locale === "zh-Hant" ? "zh-Hant-TW" : undefined;
}

/** A moment to the minute, without the year while it is this year's. Nothing for a moment that is not one. */
export function shortMoment(at: string | number | null | undefined, locale: string, now = new Date()): string {
  const date = new Date(at ?? Number.NaN);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" as const };
  return date.toLocaleString(written(locale), { ...year, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** A moment to the second, with its year. */
export function fullMoment(at: string | number | null | undefined, locale: string): string {
  const date = new Date(at ?? Number.NaN);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(written(locale));
}

/** The time of day alone, to the second, for things that happened close together. */
export function timeOfDay(at: string | number | null | undefined, locale: string): string {
  const date = new Date(at ?? Number.NaN);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString(written(locale));
}
