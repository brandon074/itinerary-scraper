import pino from "pino";
import type { Sailing, PortCall, ScrapeResult } from "../types";
import type {
  DbSailing,
  DbPortCall,
  DbShip,
  DiffResult,
  NewShip,
  NewSailing,
  RemovedSailing,
  ChangedSailing,
  FieldDiff,
  PortCallDiff,
} from "./types";
import type { DbData } from "./db";
import { portTimezone } from "./timezones";
import { utcToLocalDateStr, utcToLocalTimeStr } from "./utcToLocal";
import { normalizePortCity, portNamesMatch } from "./port-name-match";

const logger = pino({ level: process.env.LOG_LEVEL ?? "info" });

// ─── Helpers ────────────────────────────────────────────────────────

/**
 * Layer-1 identity key: ship | embark calendar date | start port | end port.
 * No clock times — scrape `departureDate` vs DB `Topic.startDateTime` date (±1 day via fuzzy stage).
 * When `departureDate` is a Date and `timezone` is set, date is local to that zone.
 */
function sailingKey(
  shipName: string,
  departureDate: string | Date,
  timezone?: string,
  departureLocation?: string,
  endLocation?: string
): string {
  const name = shipName.toLowerCase().trim();
  let dep: string;
  if (departureDate instanceof Date) {
    dep = timezone
      ? utcToLocalDateStr(departureDate, timezone)
      : departureDate.toISOString().split("T")[0];
  } else {
    dep = departureDate;
  }
  const depLoc = normalizePortCity((departureLocation ?? "").trim());
  const endLoc = normalizePortCity((endLocation ?? "").trim());
  return `${name}|${dep}|${depLoc}|${endLoc}`;
}

/** Check whether a DB port call title represents a sea day or navigational entry. */
function isDbSeaDay(title: string): boolean {
  const lower = title.toLowerCase().replace(/["']/g, "");
  return (
    lower.includes("at sea") ||
    lower.includes("sea day") ||
    lower.includes("fun day") ||
    lower.includes("onboard") ||
    lower.includes("international dateline") ||
    lower.includes("international date line") ||
    lower.includes("crossing the equator") ||
    lower.includes("cross international") ||
    lower.includes("messina strait") ||
    lower.includes("panama canal transit") ||
    lower.includes("seymour narrows")
  );
}

/** Narrative/tour-day labels should not be treated as real port TopicItems. */
function isNarrativePortLabel(title: string): boolean {
  void title;
  // Keep day/land labels in compare/apply flow; do not exclude as narrative.
  return false;
}

function stripDayWeekPrefix(title: string): string {
  let t = title.trim();
  t = t.replace(/^day\s*:?\s*\d+\s*[:\-]?\s*/i, "");
  t = t.replace(
    /^(monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat|sunday|sun)\b[\s,:-]*/i,
    ""
  );
  t = t.replace(/^debark\/?/i, "");
  t = t.replace(/^embark\/?/i, "");
  // Remove leftover leading separators from labels like "- Festival..."
  t = t.replace(/^[\s\-–—:;,.*/\\|]+/, "");
  return t.trim();
}

function normalizeScrapedPortLabel(title: string): string {
  const cleaned = stripDayWeekPrefix(title);
  return cleaned.length > 0 ? cleaned : title.trim();
}

/**
 * Parse the Topic.title pattern: "{duration}-day {itineraryName} from {departurePort}"
 * Returns null if the title doesn't match the expected format.
 */
export function parseTopicTitle(
  title: string
): {
  duration: number;
  itineraryName: string;
  departurePort: string;
} | null {
  const match = title.match(/^(\d+)-day\s+(.+?)\s+from\s+(.+)$/i);
  if (!match) return null;
  return {
    duration: parseInt(match[1], 10),
    itineraryName: match[2].trim(),
    departurePort: match[3].trim(),
  };
}

// ─── Ship comparison ────────────────────────────────────────────────

function findNewShips(
  scrapedShipNames: string[],
  dbShips: DbShip[]
): NewShip[] {
  const dbNames = new Set(dbShips.map((s) => s.title.toLowerCase().trim()));
  const seen = new Set<string>();
  const results: NewShip[] = [];

  for (const name of scrapedShipNames) {
    const key = name.toLowerCase().trim();
    if (!dbNames.has(key) && !seen.has(key)) {
      seen.add(key);
      results.push({ shipName: name });
    }
  }
  return results;
}

// ─── Port call comparison ───────────────────────────────────────────

function comparePortCalls(
  dbPortCalls: DbPortCall[],
  scrapedPorts: PortCall[]
): PortCallDiff[] {
  const diffs: PortCallDiff[] = [];
  const dbUsed = new Set<number>(); // track matched DB port calls by id
  const normalizedScrapedPorts = collapseConsecutiveSameScrapedPorts(
    scrapedPorts
  )
    .map((p) => ({ ...p, port: normalizeScrapedPortLabel(p.port) }))
    .filter((p) => !isNarrativePortLabel(p.port));

  // ── Helpers: resolve local date for a DB port call ──
  function dbLocalDate(pc: DbPortCall): string {
    const tz = portTimezone(pc.title);
    return pc.startDateTime
      ? utcToLocalDateStr(pc.startDateTime, tz)
      : pc.endDateTime
        ? utcToLocalDateStr(pc.endDateTime, tz)
        : "";
  }

  // ── Build DB indexes ──
  // Index by date → list of non-sea DB port calls on that date.
  // Also build a city-keyed index (date|city) for multi-port-per-day fallback.
  const dbByDate = new Map<string, DbPortCall[]>();
  const dbByCityKey = new Map<string, DbPortCall>();
  /** Land/cruisetour legs often have NULL start/end in DB; they never hit date-keyed lookup. */
  const dbUndated: DbPortCall[] = [];

  for (const pc of dbPortCalls) {
    if (isDbSeaDay(pc.title)) continue; // skip DB sea days
    const date = dbLocalDate(pc);
    if (date === "") {
      dbUndated.push(pc);
    }
    const city = normalizePortCity(pc.title);
    const list = dbByDate.get(date);
    if (list) {
      list.push(pc);
    } else {
      dbByDate.set(date, [pc]);
    }
    const cityKey = `${date}|${city}`;
    if (!dbByCityKey.has(cityKey)) {
      dbByCityKey.set(cityKey, pc);
    }
  }

  // ── Match scraped ports against DB ──
  // Strategy:
  //   1. Skip scraped sea days (DB doesn't store them).
  //   2. For each scraped port, look up DB ports on the same date.
  //      a. If exactly 1 DB port on that date → match directly.
  //      b. If multiple → fall back to normalized city name matching.
  //   3. Any unmatched DB ports are reported as "removed".

  for (const sp of normalizedScrapedPorts) {
    // Sea days aren't stored in the DB — skip silently
    if (sp.isSeaDay) continue;

    const date = sp.date ?? "";
    const city = normalizePortCity(sp.port);

    // Try to find a matching DB port call
    let dbPc: DbPortCall | undefined;

    const candidates = dbByDate.get(date);
    if (candidates) {
      if (candidates.length === 1 && !dbUsed.has(candidates[0].idTopicItem)) {
        // Exactly one DB port on this date — match it regardless of name
        dbPc = candidates[0];
      } else {
        // Multiple ports on same date — use city-level matching
        const cityKey = `${date}|${city}`;
        const cityMatch = dbByCityKey.get(cityKey);
        if (cityMatch && !dbUsed.has(cityMatch.idTopicItem)) {
          dbPc = cityMatch;
        } else {
          // Try each candidate: match if either city is a substring of the other
          for (const cand of candidates) {
            if (dbUsed.has(cand.idTopicItem)) continue;
            const dbCity = normalizePortCity(cand.title);
            if (city.includes(dbCity) || dbCity.includes(city)) {
              dbPc = cand;
              break;
            }
          }
        }
      }
    }

    if (!dbPc) {
      // DB stores many pre-cruise land legs with no TopicItem datetimes; those rows
      // are not indexed under the scraped calendar day — match by title instead.
      const undatedIdx = dbUndated.findIndex(
        (pc) =>
          !dbUsed.has(pc.idTopicItem) && portNamesMatch(pc.title, sp.port)
      );
      if (undatedIdx !== -1) {
        dbPc = dbUndated[undatedIdx];
      }
    }

    if (!dbPc) {
      // Added port (in scrape, not in DB)
      diffs.push({
        type: "added",
        portIdentifier: `Day ${sp.day} | ${date} | ${sp.port}`,
        scrapedPort: sp,
      });
      continue;
    }

    dbUsed.add(dbPc.idTopicItem);

    // ── Compare times for matched ports (convert DB UTC → port local tz) ──
    const fieldDiffs: FieldDiff[] = [];

    // Land/cruisetour TopicItems are often NULL/NULL; scraping still has day times.
    const skipTimeDiff =
      dbPc.startDateTime == null && dbPc.endDateTime == null;

    // Departure day (day 1): DB convention is endDateTime = departure.
    // Fallback to startDateTime for legacy rows.
    // Return day (last port): startDateTime = arrival time, no departure.
    const isDepartureDay = sp.day === 1 && !sp.arrival && sp.departure;
    const isReturnDay =
      sp === normalizedScrapedPorts[normalizedScrapedPorts.length - 1] &&
      sp.arrival &&
      !sp.departure;

    if (!skipTimeDiff && isDepartureDay) {
      const tz = portTimezone(dbPc.title);
      const dbDeparture = dbPc.endDateTime
        ? utcToLocalTimeStr(dbPc.endDateTime, tz)
        : dbPc.startDateTime
          ? utcToLocalTimeStr(dbPc.startDateTime, tz)
        : null;
      const scrapedDeparture = sp.departure ?? null;
      if (dbDeparture !== scrapedDeparture) {
        fieldDiffs.push({
          field: "departure",
          dbValue: dbDeparture,
          scrapedValue: scrapedDeparture,
        });
      }
    } else if (!skipTimeDiff && isReturnDay) {
      const tz = portTimezone(dbPc.title);
      const dbArrival = dbPc.startDateTime
        ? utcToLocalTimeStr(dbPc.startDateTime, tz)
        : null;
      const scrapedArrival = sp.arrival ?? null;
      if (dbArrival !== scrapedArrival) {
        fieldDiffs.push({
          field: "arrival",
          dbValue: dbArrival,
          scrapedValue: scrapedArrival,
        });
      }
    } else if (!skipTimeDiff) {
      const tz = portTimezone(dbPc.title);
      // Regular port: startDateTime = arrival, endDateTime = departure
      const dbArrival = dbPc.startDateTime
        ? utcToLocalTimeStr(dbPc.startDateTime, tz)
        : null;
      const scrapedArrival = sp.arrival ?? null;
      if (dbArrival !== scrapedArrival) {
        fieldDiffs.push({
          field: "arrival",
          dbValue: dbArrival,
          scrapedValue: scrapedArrival,
        });
      }

      const dbDeparture = dbPc.endDateTime
        ? utcToLocalTimeStr(dbPc.endDateTime, tz)
        : null;
      const scrapedDeparture = sp.departure ?? null;
      if (dbDeparture !== scrapedDeparture) {
        fieldDiffs.push({
          field: "departure",
          dbValue: dbDeparture,
          scrapedValue: scrapedDeparture,
        });
      }
    }

    // Compare port names (fuzzy: substring / prefix matching)
    const dbTitle = dbPc.title.trim();
    const scrapedTitle = sp.port.trim();
    if (!portNamesMatch(dbTitle, scrapedTitle)) {
      fieldDiffs.push({
        field: "portName",
        dbValue: dbTitle,
        scrapedValue: scrapedTitle,
      });
    }

    if (fieldDiffs.length > 0) {
      diffs.push({
        type: "changed",
        portIdentifier: `Day ${sp.day} | ${date} | ${sp.port}`,
        fieldDiffs,
        dbPort: dbPc,
        scrapedPort: sp,
      });
    }
  }

  // Detect removed ports (in DB, not matched by any scraped port)
  for (const pc of dbPortCalls) {
    if (isDbSeaDay(pc.title)) continue; // skip DB sea days
    if (dbUsed.has(pc.idTopicItem)) continue;
    const date = dbLocalDate(pc);
    diffs.push({
      type: "removed",
      portIdentifier: `${date} | ${pc.title}`,
      dbPort: pc,
    });
  }

  return diffs;
}

function collapseConsecutiveSameScrapedPorts(ports: PortCall[]): PortCall[] {
  const nonSea = ports
    .map((p) => ({ ...p, port: normalizeScrapedPortLabel(p.port) }))
    .filter((p) => !p.isSeaDay);
  if (nonSea.length <= 1) return nonSea;

  const result: PortCall[] = [];
  let current: PortCall = { ...nonSea[0] };

  for (let i = 1; i < nonSea.length; i++) {
    const next = nonSea[i];
    if (next.port === current.port) {
      // Merge times for continuous same-port stay.
      if (!current.arrival && next.arrival) current.arrival = next.arrival;
      if (next.departure) current.departure = next.departure;
      continue;
    }
    result.push(current);
    current = { ...next };
  }

  result.push(current);
  return result;
}

function scrapedEmbarkPort(ports: PortCall[], fallback?: string): string {
  const p = collapseConsecutiveSameScrapedPorts(ports).find(
    (x) => !x.isSeaDay && !isNarrativePortLabel(x.port)
  );
  return (p?.port || fallback || "").trim();
}

function scrapedFirstPlace(ports: PortCall[]): PortCall | undefined {
  return collapseConsecutiveSameScrapedPorts(ports).find(
    (x) => !x.isSeaDay && !isNarrativePortLabel(x.port)
  );
}

function scrapedLastPlace(ports: PortCall[]): PortCall | undefined {
  return [...collapseConsecutiveSameScrapedPorts(ports)]
    .reverse()
    .find((x) => !x.isSeaDay && !isNarrativePortLabel(x.port));
}

function scrapedDebarkPort(ports: PortCall[], fallback?: string): string {
  const p = scrapedLastPlace(ports);
  return (p?.port || fallback || "").trim();
}

function dbEmbarkPort(dbSailing: DbSailing): string {
  const candidate = dbSailing.portCalls.find(
    (p) => !isDbSeaDay(p.title) && !isNarrativePortLabel(p.title)
  );
  return (candidate?.title || dbSailing.startLocation || "").trim();
}

function dbEmbarkRow(dbSailing: DbSailing): DbPortCall | undefined {
  return dbSailing.portCalls.find(
    (p) => !isDbSeaDay(p.title) && !isNarrativePortLabel(p.title)
  );
}

function dbDebarkPort(dbSailing: DbSailing): string {
  const candidate = [...dbSailing.portCalls].reverse().find(
    (p) => !isDbSeaDay(p.title) && !isNarrativePortLabel(p.title)
  );
  return (candidate?.title || dbSailing.endLocation || "").trim();
}

function dbDebarkRow(dbSailing: DbSailing): DbPortCall | undefined {
  return [...dbSailing.portCalls].reverse().find(
    (p) => !isDbSeaDay(p.title) && !isNarrativePortLabel(p.title)
  );
}

function dbEmbarkDateTime(dbSailing: DbSailing): Date {
  const candidate = dbEmbarkRow(dbSailing);
  return candidate?.endDateTime ?? dbSailing.startDateTime;
}

function dbDebarkDateTime(dbSailing: DbSailing): Date {
  const candidate = dbDebarkRow(dbSailing);
  return candidate?.startDateTime ?? dbSailing.endDateTime;
}

function utcClockHhmm(d: Date): string {
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

// ─── Normalized whole-itinerary sequence (after same collapse rules as apply) ──

/**
 * Mirror apply path: consecutive DB TopicItems with the same title merge into one leg.
 * Sea days excluded (same as comparePortCalls / TopicItem rebuild).
 */
function collapseConsecutiveDbPortsSameTitle(
  dbPortCalls: DbPortCall[]
): Array<{ title: string; start: Date | null; end: Date | null }> {
  const filtered = dbPortCalls.filter((p) => !isDbSeaDay(p.title));
  if (filtered.length === 0) return [];
  const mapped = filtered.map((p) => ({
    title: p.title.trim(),
    start: p.startDateTime,
    end: p.endDateTime,
  }));
  const result: typeof mapped = [];
  let current = { ...mapped[0] };
  for (let i = 1; i < mapped.length; i++) {
    const next = mapped[i];
    if (next.title === current.title) {
      if (
        next.start &&
        (!current.start || next.start.getTime() < current.start.getTime())
      ) {
        current.start = next.start;
      }
      if (
        next.end &&
        (!current.end || next.end.getTime() > current.end.getTime())
      ) {
        current.end = next.end;
      }
      continue;
    }
    result.push(current);
    current = { ...next };
  }
  result.push(current);
  return result;
}

/** One line per leg: localDate|title|arrivalHH:mm|departureHH:mm (matches strict port identity). */
function dbComparableSequenceLines(
  collapsed: Array<{ title: string; start: Date | null; end: Date | null }>
): string[] {
  return collapsed.map((row) => {
    if (!row.start && !row.end) {
      return `|${row.title}||`;
    }
    const tz = portTimezone(row.title);
    const date = row.start
      ? utcToLocalDateStr(row.start, tz)
      : row.end
        ? utcToLocalDateStr(row.end, tz)
        : "";
    const arr = row.start ? utcToLocalTimeStr(row.start, tz) : "";
    const dep = row.end ? utcToLocalTimeStr(row.end, tz) : "";
    return `${date}|${row.title}|${arr}|${dep}`;
  });
}

/** Scrape side: collapse consecutive same port (merge times), drop sea days — same as comparePortCalls input. */
function scrapedComparableSequenceLines(ports: PortCall[]): string[] {
  const collapsed = collapseConsecutiveSameScrapedPorts(ports).filter(
    (p) => !p.isSeaDay && !isNarrativePortLabel(p.port)
  );
  return collapsed.map((p) => {
    const date = p.date ?? "";
    const arr = p.arrival ?? "";
    const dep = p.departure ?? "";
    return `${date}|${p.port.trim()}|${arr}|${dep}`;
  });
}

/** Split `date|title|arrival|departure` produced by db/scraped comparable line builders. */
function parseComparableLegLine(line: string): {
  date: string;
  title: string;
  arr: string;
  dep: string;
} {
  const parts = line.split("|");
  if (parts.length === 4) {
    return { date: parts[0], title: parts[1], arr: parts[2], dep: parts[3] };
  }
  if (parts.length > 4) {
    const dep = parts[parts.length - 1]!;
    const arr = parts[parts.length - 2]!;
    const date = parts[0]!;
    const title = parts.slice(1, parts.length - 2).join("|");
    return { date, title, arr, dep };
  }
  return { date: "", title: line, arr: "", dep: "" };
}

/**
 * DB land/cruisetour TopicItems often have NULL datetimes, so comparable DB lines
 * use an empty date prefix (`|Fairbanks||`) while scrape lines include tour days
 * (`2026-07-01|Fairbanks||`). Same leg if title + clock times match and any
 * missing date on one side is ignored.
 */
function comparableItineraryLegsEqual(dbLine: string, scrapeLine: string): boolean {
  if (dbLine === scrapeLine) return true;
  const d = parseComparableLegLine(dbLine);
  const s = parseComparableLegLine(scrapeLine);
  if (d.title !== s.title || d.arr !== s.arr || d.dep !== s.dep) return false;
  if (d.date === s.date) return true;
  return d.date === "" || s.date === "";
}

/** Newline-joined comparable lines (used for matching within ship|dep|ret groups). */
function comparableSequenceSignaturesEqual(dbSig: string, scrapedSig: string): boolean {
  const dbLines = dbSig.length === 0 ? [] : dbSig.split("\n");
  const scLines = scrapedSig.length === 0 ? [] : scrapedSig.split("\n");
  if (dbLines.length !== scLines.length) return false;
  return dbLines.every((l, i) => comparableItineraryLegsEqual(l, scLines[i]!));
}

function firstItinerarySequenceMismatch(
  dbLines: string[],
  scLines: string[]
): string {
  const n = Math.max(dbLines.length, scLines.length);
  for (let i = 0; i < n; i++) {
    const d = dbLines[i];
    const s = scLines[i];
    if (!comparableItineraryLegsEqual(d ?? "", s ?? "")) {
      return `Leg ${i + 1}: DB "${d ?? "(missing)"}" vs scrape "${s ?? "(missing)"}"`;
    }
  }
  return `Leg count: DB ${dbLines.length} vs scrape ${scLines.length}`;
}

/**
 * After normalizing both sides like the apply pipeline (collapse same-port runs, no sea days),
 * compare full port sequences (date + name + clock times). Any line difference = different cruise.
 */
function compareNormalizedItinerarySequence(
  dbPortCalls: DbPortCall[],
  scrapedPorts: PortCall[]
): FieldDiff[] {
  const dbLines = dbComparableSequenceLines(
    collapseConsecutiveDbPortsSameTitle(dbPortCalls)
  );
  const scLines = scrapedComparableSequenceLines(scrapedPorts);
  if (
    dbLines.length === scLines.length &&
    dbLines.every((l, i) => comparableItineraryLegsEqual(l, scLines[i]!))
  ) {
    return [];
  }
  const hint = firstItinerarySequenceMismatch(dbLines, scLines);
  return [
    {
      field: "itinerarySequence",
      dbValue: `${hint}\n--- DB (${dbLines.length} legs) ---\n${dbLines.join("\n")}`,
      scrapedValue: `--- Scrape (${scLines.length} legs) ---\n${scLines.join("\n")}`,
    },
  ];
}

// ─── Sailing comparison ─────────────────────────────────────────────

/** Stable order for sailing-level field diffs in reports (identity first, then times, title, port). */
const SAILING_FIELD_ORDER = [
  "shipName",
  "departureDate",
  "itinerarySequence",
  "departureTime",
  "returnTime",
  "departurePort",
  "endPort",
  "itineraryName",
];

function sortSailingFieldDiffs(diffs: FieldDiff[]): void {
  const rank = (f: string) => {
    const i = SAILING_FIELD_ORDER.indexOf(f);
    return i === -1 ? SAILING_FIELD_ORDER.length : i;
  };
  diffs.sort((a, b) => rank(a.field) - rank(b.field));
}

/**
 * Calendar date from `Topic.startDateTime` as stored (UTC date component of ISO string).
 * Lindblad sync intentionally does not convert via port timezone — only this vs scrape YYYY-MM-DD.
 */
function topicStartDateUtcYmd(startDateTime: Date): string {
  return startDateTime.toISOString().split("T")[0];
}

function compareSailingFields(
  dbSailing: DbSailing,
  scraped: Sailing,
  dbShipDisplayName: string,
  options?: { minimalTitleAndStartDateOnly?: boolean }
): FieldDiff[] {
  const minimalTitleAndStartDateOnly = !!options?.minimalTitleAndStartDateOnly;
  const firstPlace = scrapedFirstPlace(scraped.ports);
  const lastPlace = scrapedLastPlace(scraped.ports);
  const scrapedStartDate = firstPlace?.date || scraped.departureDate;

  // Lindblad: only `Topic.startDateTime` (date) + `Topic.title` vs scrape; no timezone shift, no ship diff.
  if (minimalTitleAndStartDateOnly) {
    const diffs: FieldDiff[] = [];
    const dbYmd = topicStartDateUtcYmd(dbSailing.startDateTime);
    if (dbYmd !== scrapedStartDate) {
      diffs.push({
        field: "departureDate",
        dbValue: dbYmd,
        scrapedValue: scrapedStartDate,
      });
    }
    if (dbSailing.title.trim().toLowerCase() !== scraped.itineraryName.trim().toLowerCase()) {
      diffs.push({
        field: "itineraryName",
        dbValue: dbSailing.title,
        scrapedValue: scraped.itineraryName,
      });
    }
    sortSailingFieldDiffs(diffs);
    return diffs;
  }

  const diffs: FieldDiff[] = [];
  const embarkPort = (firstPlace?.port || scrapedEmbarkPort(scraped.ports, scraped.departurePort)).trim();
  const debarkPort = (lastPlace?.port || scrapedDebarkPort(scraped.ports)).trim();
  const scrapedStartTime = firstPlace?.departure ?? null;
  const scrapedEndTime = lastPlace?.arrival ?? null;
  const dbEmbark = dbEmbarkPort(dbSailing);
  const dbDebark = dbDebarkPort(dbSailing);
  const dbEmbarkPc = dbEmbarkRow(dbSailing);
  const dbDebarkPc = dbDebarkRow(dbSailing);
  const dbEmbarkDt = dbEmbarkDateTime(dbSailing);
  const dbDebarkDt = dbDebarkDateTime(dbSailing);

  // Resolve timezone from departure port (used for sailing-level times)
  const departureTz = portTimezone(embarkPort);

  // Identity: ship (DB TopicEntity title vs scrape)
  if (dbShipDisplayName.trim().toLowerCase() !== scraped.shipName.trim().toLowerCase()) {
    diffs.push({
      field: "shipName",
      dbValue: dbShipDisplayName,
      scrapedValue: scraped.shipName,
    });
  }

  // Identity: embark date
  // If DB has no explicit embark time on the first leg, treat Topic.startDateTime as date-only
  // and do not timezone-shift it (prevents false previous-day drift at 00:00 UTC).
  const dbDepartureDate = dbEmbarkPc?.endDateTime
    ? utcToLocalDateStr(dbEmbarkDt, departureTz)
    : dbSailing.startDateTime.toISOString().split("T")[0];
  if (dbDepartureDate !== scrapedStartDate) {
    diffs.push({
      field: "departureDate",
      dbValue: dbDepartureDate,
      scrapedValue: scrapedStartDate,
    });
  }

  // Parse DB topic title for departure-port fallback only.
  const parsed = parseTopicTitle(dbSailing.title);

  // Compare departure time (only if scraped value is available)
  if (scrapedStartTime) {
    const dbDepartureTime = dbEmbarkPc?.endDateTime
      ? utcToLocalTimeStr(dbEmbarkDt, departureTz)
      : utcClockHhmm(dbSailing.startDateTime);
    if (dbDepartureTime !== scrapedStartTime) {
      diffs.push({
        field: "departureTime",
        dbValue: dbDepartureTime,
        scrapedValue: scrapedStartTime,
      });
    }
  }

  // Compare disembark time using endpoint rule:
  // - scrape: arrival-only leg
  // - DB: startDateTime-only TopicItem
  if (scrapedEndTime) {
    const dbReturnTime = dbDebarkPc?.startDateTime
      ? utcToLocalTimeStr(
          dbDebarkDt,
          portTimezone(debarkPort || dbDebark || embarkPort)
        )
      : utcClockHhmm(dbSailing.endDateTime);
    if (dbReturnTime !== scrapedEndTime) {
      diffs.push({
        field: "returnTime",
        dbValue: dbReturnTime,
        scrapedValue: scrapedEndTime,
      });
    }
  }

  // Compare duration — SKIPPED.
  // The DB title uses a "nights" or legacy convention ("2-day") while
  // CruiseMapper reports total calendar days ("4 days").  The mismatch
  // is systematic and not actionable, so we skip it to reduce noise.

  // Compare title directly against scraped itinerary name (case-insensitive).
  // This intentionally avoids parsing title fragments for itinerary detection.
  if (dbSailing.title.trim().toLowerCase() !== scraped.itineraryName.trim().toLowerCase()) {
    diffs.push({
      field: "itineraryName",
      dbValue: dbSailing.title,
      scrapedValue: scraped.itineraryName,
    });
  }

  // Compare departure port using Topic.startLocation as source of truth.
  // Fall back to parsed title only when startLocation is empty.
  const dbDeparturePort = (dbEmbark || dbSailing.startLocation || parsed?.departurePort || "").trim();
  if (!portNamesMatch(dbDeparturePort, embarkPort)) {
    diffs.push({
      field: "departurePort",
      dbValue: dbDeparturePort,
      scrapedValue: embarkPort,
    });
  }

  const dbEndPort = (dbDebark || dbSailing.endLocation || "").trim();
  if (debarkPort && !portNamesMatch(dbEndPort, debarkPort)) {
    diffs.push({
      field: "endPort",
      dbValue: dbEndPort,
      scrapedValue: debarkPort,
    });
  }

  return diffs;
}

// ─── Main diff function ─────────────────────────────────────────────

/**
 * Compare scraped data against DB data and produce a DiffResult.
 */
export function computeDiff(
  cruiseLine: string,
  scrapeResult: ScrapeResult,
  dbData: DbData
): DiffResult {
  const { ships: dbShips, sailings: dbSailings, shipById } = dbData;
  const minimalTitleAndStartDateOnly = /lindblad/i.test(cruiseLine);

  // ── 1. Detect new ships ──
  const scrapedShipNames = scrapeResult.ships;
  const newShips = findNewShips(scrapedShipNames, dbShips);

  // ── 2. Build reverse lookup: TopicEntity.id → ship name ──
  const shipNameById = new Map<number, string>();
  for (const [id, ship] of shipById) {
    shipNameById.set(id, ship.title);
  }

  // ── 3. Group DB sailings by key (level-1 identity) ──
  // ship + Topic.startDateTime calendar date (UTC YYYY-MM-DD from ISO string) + embark port + end port.
  // Lindblad: ports omitted from key; date is not timezone-adjusted. ±1 day fuzzy match is off for Lindblad.
  const dbGroups = new Map<string, DbSailing[]>();
  for (const ds of dbSailings) {
    const shipName = shipNameById.get(ds.idTopicEntity);
    if (!shipName) continue; // orphan sailing (no matching ship entity)
    const parsed = parseTopicTitle(ds.title);
    // DB startLocation is the source of truth for embark location identity.
    // Topic.title may contain "From ... to ..." as part of itinerary text and
    // can be mis-parsed by parseTopicTitle().
    const departureLocation = minimalTitleAndStartDateOnly
      ? ""
      : (dbEmbarkPort(ds) || ds.startLocation || parsed?.departurePort || "");
    const endLocation = minimalTitleAndStartDateOnly
      ? ""
      : (dbDebarkPort(ds) || ds.endLocation || "");
    const topicStartYmd = topicStartDateUtcYmd(ds.startDateTime);
    const key = sailingKey(
      shipName,
      topicStartYmd,
      undefined,
      departureLocation,
      endLocation
    );
    const list = dbGroups.get(key) ?? [];
    list.push(ds);
    dbGroups.set(key, list);
  }

  // ── 4. Group scraped sailings by key (level-1 identity) ──
  const scrapedGroups = new Map<string, Sailing[]>();
  for (const ss of scrapeResult.sailings) {
    const firstPlace = scrapedFirstPlace(ss.ports);
    const lastPlace = scrapedLastPlace(ss.ports);
    const embarkPort = minimalTitleAndStartDateOnly
      ? ""
      : scrapedEmbarkPort(ss.ports, ss.departurePort);
    const embarkDate = firstPlace?.date || ss.departureDate;
    const endPort = minimalTitleAndStartDateOnly ? "" : scrapedDebarkPort(ss.ports);
    const key = sailingKey(
      ss.shipName,
      embarkDate,
      undefined,
      embarkPort,
      endPort
    );
    const list = scrapedGroups.get(key) ?? [];
    list.push(ss);
    scrapedGroups.set(key, list);
  }

  // ── 5. Determine which ships were actually scraped ──
  const scrapedShipNamesLower = new Set(
    scrapedShipNames.map((n) => n.toLowerCase().trim())
  );

  // ── 6. Categorize sailings ──
  const newSailings: NewSailing[] = [];
  const changedSailings: ChangedSailing[] = [];
  const removedSailings: RemovedSailing[] = [];
  let unchangedCount = 0;
  const matchedPairs: Array<{
    key: string;
    db: DbSailing;
    scraped: Sailing;
    keyMatch: "exact" | "fuzzy_departure";
  }> = [];

  function splitKeyParts(key: string): {
    ship: string;
    dep: string;
    depLoc: string;
    endLoc: string;
  } | null {
    const [ship, dep, depLoc, endLoc] = key.split("|");
    if (!ship || !dep || depLoc == null || endLoc == null) {
      return null;
    }
    return { ship, dep, depLoc, endLoc };
  }

  function shiftedDepartureKey(key: string, offsetDays: number): string | null {
    const parts = splitKeyParts(key);
    if (!parts) return null;
    const d = new Date(`${parts.dep}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return null;
    d.setUTCDate(d.getUTCDate() + offsetDays);
    const shifted = d.toISOString().split("T")[0];
    return `${parts.ship}|${shifted}|${parts.depLoc}|${parts.endLoc}`;
  }

  const dbKeyParts = [...dbGroups.keys()]
    .map((key) => ({ key, parts: splitKeyParts(key) }))
    .filter((x): x is { key: string; parts: NonNullable<ReturnType<typeof splitKeyParts>> } => !!x.parts);

  function quotedList(values: string[]): string {
    const uniq = [...new Set(values.filter(Boolean))];
    if (uniq.length === 0) return "(none)";
    const shown = uniq.slice(0, 5).map((v) => `"${v}"`).join(", ");
    return uniq.length > 5 ? `${shown}, ...` : shown;
  }

  function buildNewSailingReason(scrapedKey: string): string {
    const sp = splitKeyParts(scrapedKey);
    if (!sp) return "Unable to parse level-1 key.";

    const sameShip = dbKeyParts.filter((k) => k.parts.ship === sp.ship);
    if (sameShip.length === 0) {
      return "No DB sailing for this ship in the current window.";
    }
    const sameEmbarkDate = sameShip.filter((k) => k.parts.dep === sp.dep);
    if (sameEmbarkDate.length === 0) {
      return `Ship exists, but no DB sailing on embark date ${sp.dep}.`;
    }
    const sameEmbarkPort = sameEmbarkDate.filter((k) => k.parts.depLoc === sp.depLoc);
    if (sameEmbarkPort.length === 0) {
      return `Embark port mismatch. DB embark ports: ${quotedList(sameEmbarkDate.map((k) => k.parts.depLoc))}; scrape "${sp.depLoc}".`;
    }
    const sameEndPort = sameEmbarkPort.filter((k) => k.parts.endLoc === sp.endLoc);
    if (sameEndPort.length === 0) {
      return `End port mismatch. DB end ports: ${quotedList(sameEmbarkPort.map((k) => k.parts.endLoc))}; scrape "${sp.endLoc}".`;
    }
    return "Level-1 key matched, but no remaining DB row after same-key pairing.";
  }

  function pairWithinKey(
    key: string,
    dbList: DbSailing[],
    scrapedList: Sailing[],
    keyMatch: "exact" | "fuzzy_departure"
  ): { remainingDb: DbSailing[]; remainingScraped: Sailing[] } {
    if (minimalTitleAndStartDateOnly) {
      const dbUnused = dbList.map((_, i) => i);
      const usedDb = new Set<number>();
      const usedScraped = new Set<number>();
      // Prefer exact title pairing within same identity bucket.
      for (let si = 0; si < scrapedList.length; si++) {
        const scrapedTitle = scrapedList[si].itineraryName.trim().toLowerCase();
        for (const di of dbUnused) {
          if (usedDb.has(di)) continue;
          if (dbList[di].title.trim().toLowerCase() === scrapedTitle) {
            usedDb.add(di);
            usedScraped.add(si);
            matchedPairs.push({ key, db: dbList[di], scraped: scrapedList[si], keyMatch });
            break;
          }
        }
      }
      const remainingDb = dbList.filter((_, i) => !usedDb.has(i));
      const remainingScraped = scrapedList.filter((_, i) => !usedScraped.has(i));
      const pairCount = Math.min(remainingDb.length, remainingScraped.length);
      for (let i = 0; i < pairCount; i++) {
        matchedPairs.push({
          key,
          db: remainingDb[i],
          scraped: remainingScraped[i],
          keyMatch,
        });
      }
      return {
        remainingDb: remainingDb.slice(pairCount),
        remainingScraped: remainingScraped.slice(pairCount),
      };
    }

    // Build comparable sequence signatures after normalization.
    const dbSig = dbList.map((db) =>
      dbComparableSequenceLines(
        collapseConsecutiveDbPortsSameTitle(db.portCalls)
      ).join("\n")
    );
    const scrapedSig = scrapedList.map((s) =>
      scrapedComparableSequenceLines(s.ports).join("\n")
    );

    const usedDb = new Set<number>();
    const usedScraped = new Set<number>();

    // 1) Exact itinerary-sequence match.
    for (let si = 0; si < scrapedList.length; si++) {
      if (usedScraped.has(si)) continue;
      for (let di = 0; di < dbList.length; di++) {
        if (usedDb.has(di)) continue;
        if (comparableSequenceSignaturesEqual(dbSig[di], scrapedSig[si])) {
          usedScraped.add(si);
          usedDb.add(di);
          matchedPairs.push({ key, db: dbList[di], scraped: scrapedList[si], keyMatch });
          break;
        }
      }
    }

    // 2) Remaining rows: pair by position within same identity bucket.
    const remainingDbIdx: number[] = [];
    const remainingScrapedIdx: number[] = [];
    for (let di = 0; di < dbList.length; di++) {
      if (!usedDb.has(di)) remainingDbIdx.push(di);
    }
    for (let si = 0; si < scrapedList.length; si++) {
      if (!usedScraped.has(si)) remainingScrapedIdx.push(si);
    }
    const pairCount = Math.min(remainingDbIdx.length, remainingScrapedIdx.length);
    for (let i = 0; i < pairCount; i++) {
      matchedPairs.push({
        key,
        db: dbList[remainingDbIdx[i]],
        scraped: scrapedList[remainingScrapedIdx[i]],
        keyMatch,
      });
    }

    return {
      remainingDb: remainingDbIdx.slice(pairCount).map((i) => dbList[i]),
      remainingScraped: remainingScrapedIdx.slice(pairCount).map((i) => scrapedList[i]),
    };
  }

  // Stage A: exact-key matching (ship+embark date+embark location)
  const dbResidual = new Map<string, DbSailing[]>();
  const scrapedResidual = new Map<string, Sailing[]>();
  const allKeys = new Set<string>([...dbGroups.keys(), ...scrapedGroups.keys()]);
  for (const key of allKeys) {
    const dbList = dbGroups.get(key) ?? [];
    // Keep every scraped row: NCL (and similar) emit multiple sellable products
    // (cruisetours, packages) per ship/date that share the same level-1 key and
    // identical port/times; deduping them hid ~86/1042 sailings from NEW/CHANGED.
    const scrapedList = scrapedGroups.get(key) ?? [];
    if (dbList.length === 0 && scrapedList.length > 0) {
      scrapedResidual.set(key, [...scrapedList]);
      continue;
    }
    if (scrapedList.length === 0 && dbList.length > 0) {
      dbResidual.set(key, [...dbList]);
      continue;
    }
    if (dbList.length === 0 && scrapedList.length === 0) continue;
    const rem = pairWithinKey(key, dbList, scrapedList, "exact");
    if (rem.remainingDb.length > 0) dbResidual.set(key, rem.remainingDb);
    if (rem.remainingScraped.length > 0) scrapedResidual.set(key, rem.remainingScraped);
  }

  // Stage B: fuzzy ±1-day embark-date matching for unmatched strict-key groups.
  // Lindblad (minimal) uses exact calendar date only — off-by-one → new + removed, not fuzzy pair.
  if (!minimalTitleAndStartDateOnly) {
    const residualScrapedKeys = [...scrapedResidual.keys()];
    for (const scrapedKey of residualScrapedKeys) {
      const scrapedList = scrapedResidual.get(scrapedKey);
      if (!scrapedList || scrapedList.length === 0) continue;

      let matchedDbKey: string | null = null;
      for (const offset of [-1, 1]) {
        const candidate = shiftedDepartureKey(scrapedKey, offset);
        if (!candidate) continue;
        const dbList = dbResidual.get(candidate);
        if (dbList && dbList.length > 0) {
          matchedDbKey = candidate;
          logger.warn(
            { scrapedKey, matchedKey: candidate, offsetDays: offset },
            "Fuzzy ±1 day match used — scraped and DB departure dates differ by %d day(s)",
            Math.abs(offset)
          );
          break;
        }
      }

      if (!matchedDbKey) continue;
      const dbList = dbResidual.get(matchedDbKey) ?? [];
      const rem = pairWithinKey(scrapedKey, dbList, scrapedList, "fuzzy_departure");
      if (rem.remainingDb.length > 0) {
        dbResidual.set(matchedDbKey, rem.remainingDb);
      } else {
        dbResidual.delete(matchedDbKey);
      }
      if (rem.remainingScraped.length > 0) {
        scrapedResidual.set(scrapedKey, rem.remainingScraped);
      } else {
        scrapedResidual.delete(scrapedKey);
      }
    }
  }

  // Remaining unmatched scraped -> new
  for (const [key, list] of scrapedResidual) {
    const [, date] = key.split("|");
    const reason = buildNewSailingReason(key);
    for (const sailing of list) {
      newSailings.push({
        shipName: sailing.shipName,
        departureDate: date ?? "",
        sailing,
        reason,
      });
    }
  }

  // Remaining unmatched db -> removed
  for (const [key, list] of dbResidual) {
    const [, date] = key.split("|");
    for (const dbSailing of list) {
      const shipName = shipNameById.get(dbSailing.idTopicEntity) ?? "Unknown";
      removedSailings.push({
        shipName,
        departureDate: date ?? "",
        dbSailing,
      });
    }
  }

  // Changed/unchanged among matched strict-key pairs.
  for (const pair of matchedPairs) {
    const db = pair.db;
    const scraped = pair.scraped;
    const dbShipName = shipNameById.get(db.idTopicEntity) ?? scraped.shipName;

    const fieldDiffs = compareSailingFields(db, scraped, dbShipName, {
      minimalTitleAndStartDateOnly,
    });
    if (!minimalTitleAndStartDateOnly) {
      fieldDiffs.push(
        ...compareNormalizedItinerarySequence(db.portCalls, scraped.ports)
      );
    }
    sortSailingFieldDiffs(fieldDiffs);
    const portCallDiffs = minimalTitleAndStartDateOnly
      ? []
      : comparePortCalls(db.portCalls, scraped.ports);

    if (fieldDiffs.length > 0 || portCallDiffs.length > 0) {
      const [, date] = pair.key.split("|");
      changedSailings.push({
        shipName: scraped.shipName,
        departureDate: date ?? "",
        dbSailing: db,
        scrapedSailing: scraped,
        fieldDiffs,
        portCallDiffs,
        keyMatch: pair.keyMatch,
      });
    } else {
      unchangedCount++;
    }
  }

  // Sort results for consistent output
  newSailings.sort((a, b) => a.shipName.localeCompare(b.shipName) || a.departureDate.localeCompare(b.departureDate));
  changedSailings.sort((a, b) => a.shipName.localeCompare(b.shipName) || a.departureDate.localeCompare(b.departureDate));
  removedSailings.sort((a, b) => a.shipName.localeCompare(b.shipName) || a.departureDate.localeCompare(b.departureDate));

  return {
    cruiseLine,
    diffedAt: new Date().toISOString(),
    scrapeWindowStart: scrapeResult.windowStart,
    scrapeWindowEnd: scrapeResult.windowEnd,
    summary: {
      totalDbSailingsInWindow: dbSailings.length,
      totalScrapedSailings: scrapeResult.totalSailings,
      newShips: newShips.length,
      newSailings: newSailings.length,
      changedSailings: changedSailings.length,
      removedSailings: removedSailings.length,
      unchangedSailings: unchangedCount,
    },
    newShips,
    newSailings,
    changedSailings,
    removedSailings,
  };
}
