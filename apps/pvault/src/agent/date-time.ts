import { z } from "zod";

import { instantOf } from "@paper-vault/validators";

const DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/** Date.parse rolls 30 February over into March, so the calendar date must come back unchanged. */
const isOnTheCalendar = (text: string): boolean => {
  const date = text.slice(0, 10);
  const epochMs = Date.parse(`${date}T00:00:00Z`);
  return (
    !Number.isNaN(epochMs) &&
    new Date(epochMs).toISOString().slice(0, 10) === date
  );
};

/** An RFC 3339 date-time, in UTC or with an offset, as the Instant it names (F11, F16). An Instant keeps milliseconds, so finer digits drop. */
export const DateTime = z
  .string()
  .regex(DATE_TIME)
  .refine(isOnTheCalendar, "Not a date and time on the calendar")
  .transform((text) => instantOf(Date.parse(text)));
