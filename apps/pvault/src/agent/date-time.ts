import { z } from "zod";

import { Instant } from "@paper-vault/validators";

const DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const isOnTheCalendar = (text: string): boolean =>
  Instant.safeParse(`${text.slice(0, 10)}T00:00:00.000Z`).success;

/** An RFC 3339 date-time, in UTC or with an offset, as the Instant it names (F11, F16). An Instant keeps milliseconds, so finer digits drop. */
export const DateTime = z
  .string()
  .regex(DATE_TIME)
  .refine(isOnTheCalendar, "Not a date and time on the calendar")
  .transform((text) => new Date(text).toISOString())
  // Refused, not thrown: an offset can carry the last day of 9999 into a year of five digits.
  .pipe(Instant);
