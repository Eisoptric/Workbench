import { fullMoment, shortMoment, timeOfDay } from "../domain/when.js";
import { locale } from "./language.js";

type Moment = string | number | null | undefined;

/** A moment to the minute, in the interface's language. Put `whenFull` in the element's title. */
export const when = (at: Moment): string => shortMoment(at, locale);
/** A moment to the second, with its year, in the interface's language. */
export const whenFull = (at: Moment): string => fullMoment(at, locale);
/** The time of day to the second, in the interface's language. */
export const whenTime = (at: Moment): string => timeOfDay(at, locale);
