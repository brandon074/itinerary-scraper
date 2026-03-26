/**
 * Convert between UTC Date objects and local-timezone date/time strings.
 *
 * Uses the built-in Intl.DateTimeFormat API — no external dependencies.
 */

import pino from "pino";

const logger = pino({ level: process.env.LOG_LEVEL ?? "info" });

/** Safely extract a part value from Intl.DateTimeFormat parts. */
function getPart(parts: Intl.DateTimeFormatPart[], type: string, context: string): string {
  const part = parts.find((p) => p.type === type);
  if (!part) {
    throw new Error(`Missing "${type}" in DateTimeFormat parts for ${context}: ${JSON.stringify(parts)}`);
  }
  return part.value;
}

/**
 * Convert a UTC Date to a "YYYY-MM-DD" string in the given IANA timezone.
 */
export function utcToLocalDateStr(utcDate: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(utcDate);

  const year = getPart(parts, "year", timezone);
  const month = getPart(parts, "month", timezone);
  const day = getPart(parts, "day", timezone);
  return `${year}-${month}-${day}`;
}

/**
 * Convert a UTC Date to a "HH:MM" string (24-hour) in the given IANA timezone.
 */
export function utcToLocalTimeStr(utcDate: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(utcDate);

  const hour = getPart(parts, "hour", timezone);
  const minute = getPart(parts, "minute", timezone);
  return `${hour}:${minute}`;
}

/**
 * Extract local date/time components from a UTC Date in a given timezone.
 * Returns { year, month (1-based), day, hour, minute }.
 */
function getLocalParts(
  utcDate: Date,
  timezone: string
): { year: number; month: number; day: number; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(utcDate);

  return {
    year: parseInt(getPart(parts, "year", timezone)),
    month: parseInt(getPart(parts, "month", timezone)),
    day: parseInt(getPart(parts, "day", timezone)),
    hour: parseInt(getPart(parts, "hour", timezone)),
    minute: parseInt(getPart(parts, "minute", timezone)),
  };
}

/**
 * Convert a local date string ("YYYY-MM-DD") and time string ("HH:MM") in a
 * given IANA timezone back to a UTC Date object.
 *
 * Strategy:
 *   1. Treat the desired local time as if it were UTC ("guess").
 *   2. See what local time that guess actually maps to via Intl.DateTimeFormat.
 *   3. Compute the correction and apply it.
 *   4. Verify with a second pass — if the first correction shifted across a
 *      DST boundary or the timezone is far from UTC (e.g. UTC+13/+14),
 *      the offset may have changed.  A second correction fixes this.
 *
 * Edge case — spring-forward gap:
 *   If the requested local time falls in a spring-forward gap (e.g. 02:30 when
 *   clocks jump from 02:00 to 03:00), the result is the UTC instant where the
 *   clock resumes after the gap (i.e. 03:00 local = the first valid time).
 */
export function localToUtcDateTime(
  dateStr: string,
  timeStr: string,
  timezone: string
): Date {
  // Parse and validate the local date/time components
  const dateParts = dateStr.split("-");
  const timeParts = timeStr.split(":");

  if (dateParts.length !== 3 || timeParts.length < 2) {
    throw new Error(
      `Invalid date/time format: date="${dateStr}" time="${timeStr}" (expected YYYY-MM-DD and HH:MM)`
    );
  }

  const [year, month, day] = dateParts.map(Number);
  const [hour, minute] = timeParts.map(Number);

  if ([year, month, day, hour, minute].some((v) => isNaN(v))) {
    throw new Error(
      `Non-numeric date/time components: date="${dateStr}" time="${timeStr}"`
    );
  }

  const desiredLocalMs = Date.UTC(year, month - 1, day, hour, minute, 0);

  // ── Pass 1: initial guess (assume local ≈ UTC) ──
  const guess1 = new Date(desiredLocalMs);
  const local1 = getLocalParts(guess1, timezone);
  const actual1Ms = Date.UTC(local1.year, local1.month - 1, local1.day, local1.hour, local1.minute, 0);
  const correction1 = desiredLocalMs - actual1Ms;
  const result1 = new Date(guess1.getTime() + correction1);

  // ── Pass 2: verify and refine ──
  // The first correction may have crossed a DST boundary, changing the offset.
  // A second pass ensures we converge to the correct UTC time.
  const local2 = getLocalParts(result1, timezone);
  const actual2Ms = Date.UTC(local2.year, local2.month - 1, local2.day, local2.hour, local2.minute, 0);

  if (actual2Ms === desiredLocalMs) {
    // Pass 1 was correct — the round-trip matches
    return result1;
  }

  // Apply second correction (handles DST boundary crossings and extreme offsets)
  const correction2 = desiredLocalMs - actual2Ms;
  const result2 = new Date(result1.getTime() + correction2);

  // Verify the final result round-trips correctly; if not, the requested local
  // time falls in a spring-forward gap (e.g. 02:30 when clocks jump 02:00→03:00).
  const local3 = getLocalParts(result2, timezone);
  const actual3Ms = Date.UTC(local3.year, local3.month - 1, local3.day, local3.hour, local3.minute, 0);
  if (actual3Ms !== desiredLocalMs) {
    logger.warn(
      { dateStr, timeStr, timezone, resolvedLocal: `${local3.year}-${String(local3.month).padStart(2, "0")}-${String(local3.day).padStart(2, "0")} ${String(local3.hour).padStart(2, "0")}:${String(local3.minute).padStart(2, "0")}` },
      "Requested local time falls in a DST spring-forward gap — resolved to first valid time after gap"
    );
  }

  return result2;
}
