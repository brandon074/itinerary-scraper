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

const logger = pino({ level: process.env.LOG_LEVEL ?? "info" });

// ─── Helpers ────────────────────────────────────────────────────────

/**
 * Composite key for matching sailings: "ship name (lower)|YYYY-MM-DD".
 *
 * When `timezone` is supplied the Date is converted to local time before
 * extracting the date portion (prevents off-by-one when a UTC midnight
 * crossing differs from the local date).
 */
function sailingKey(
  shipName: string,
  departureDate: string | Date,
  timezone?: string
): string {
  const name = shipName.toLowerCase().trim();
  let date: string;
  if (departureDate instanceof Date) {
    date = timezone
      ? utcToLocalDateStr(departureDate, timezone)
      : departureDate.toISOString().split("T")[0];
  } else {
    date = departureDate;
  }
  return `${name}|${date}`;
}

/**
 * Extract the first "city" segment from a port name for fuzzy matching.
 * "Cozumel, Mexico, Riviera Maya" → "cozumel"
 * '"Fun Day" at Sea' → "fun day at sea"
 */
function normalizePortCity(name: string): string {
  return name
    .toLowerCase()
    .replace(/["']/g, "")
    .split(",")[0]
    .trim();
}

/**
 * Check whether two port names refer to the same place.
 * Handles cases where the DB stores a short name (e.g. "Puerto Plata")
 * and the scraper returns a verbose name (e.g. "Puerto Plata-Amber Cove, Dominicana").
 *
 * Strategy:
 *  1. Exact match on normalizePortCity (first comma segment, lowercased).
 *  2. Strip periods/hyphens and check if the shorter name is a prefix or
 *     substring of the longer full-text (handles "St. Thomas" vs
 *     "St Thomas Island USVI, Charlotte Amalie, US Virgin Islands").
 *  3. Check if either normalized city contains the other as a substring
 *     (handles parenthetical variants like "Road Town (Tortola)" matching
 *     "Tortola Island BVI, Road Town, UK Virgin Islands").
 */
function portNamesMatch(dbName: string, scrapedName: string): boolean {
  const dbCity = normalizePortCity(dbName);
  const scCity = normalizePortCity(scrapedName);
  if (dbCity === scCity) return true;

  // Strip periods for "St." vs "St" comparisons, collapse whitespace
  const strip = (s: string) => s.replace(/\./g, "").replace(/\s+/g, " ");
  const dbStripped = strip(dbCity);
  const scStripped = strip(scCity);
  if (dbStripped === scStripped) return true;

  // Check if DB city is a prefix/substring of the full scraped name (lowercased)
  // Require minimum 4 chars to avoid false matches (e.g. "San" matching "San Diego")
  const scFull = strip(scrapedName.toLowerCase().replace(/["']/g, ""));
  if (dbStripped.length >= 4 && scFull.includes(dbStripped)) return true;

  // Check if scraped city is a prefix/substring of the full DB name (lowercased)
  const dbFull = strip(dbName.toLowerCase().replace(/["']/g, ""));
  if (scStripped.length >= 4 && dbFull.includes(scStripped)) return true;

  // Check parenthetical content: extract "Tortola" from "Road Town (Tortola)"
  const parenMatch = dbName.match(/\(([^)]+)\)/);
  if (parenMatch) {
    const inside = strip(parenMatch[1].toLowerCase());
    if (inside.length >= 4 && scFull.includes(inside)) return true;
  }

  return false;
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

  for (const pc of dbPortCalls) {
    if (isDbSeaDay(pc.title)) continue; // skip DB sea days
    const date = dbLocalDate(pc);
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

  for (const sp of scrapedPorts) {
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
    const tz = portTimezone(dbPc.title);

    // Departure day (day 1): startDateTime = departure time, no arrival.
    // Return day (last port): startDateTime = arrival time, no departure.
    const isDepartureDay = sp.day === 1 && !sp.arrival && sp.departure;
    const isReturnDay =
      sp === scrapedPorts[scrapedPorts.length - 1] &&
      sp.arrival &&
      !sp.departure;

    if (isDepartureDay) {
      const dbDeparture = dbPc.startDateTime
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
    } else if (isReturnDay) {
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
    } else {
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

// ─── Sailing comparison ─────────────────────────────────────────────

function compareSailingFields(
  dbSailing: DbSailing,
  scraped: Sailing
): FieldDiff[] {
  const diffs: FieldDiff[] = [];

  // Resolve timezone from departure port (used for sailing-level times)
  const departureTz = portTimezone(scraped.departurePort);

  // Parse DB topic title for structured comparison
  const parsed = parseTopicTitle(dbSailing.title);

  // Compare departure time (only if scraped value is available)
  if (scraped.departureTime !== undefined) {
    const dbDepartureTime = utcToLocalTimeStr(dbSailing.startDateTime, departureTz);
    if (dbDepartureTime !== scraped.departureTime) {
      diffs.push({
        field: "departureTime",
        dbValue: dbDepartureTime,
        scrapedValue: scraped.departureTime,
      });
    }
  }

  // Compare return date (convert to departure port local time — round-trip
  // cruises return to the same port)
  const dbReturnDate = utcToLocalDateStr(dbSailing.endDateTime, departureTz);
  if (dbReturnDate !== scraped.returnDate) {
    diffs.push({
      field: "returnDate",
      dbValue: dbReturnDate,
      scrapedValue: scraped.returnDate,
    });
  }

  // Compare return time (only if scraped value is available)
  if (scraped.returnTime !== undefined) {
    const dbReturnTime = utcToLocalTimeStr(dbSailing.endDateTime, departureTz);
    if (dbReturnTime !== scraped.returnTime) {
      diffs.push({
        field: "returnTime",
        dbValue: dbReturnTime,
        scrapedValue: scraped.returnTime,
      });
    }
  }

  // Compare duration — SKIPPED.
  // The DB title uses a "nights" or legacy convention ("2-day") while
  // CruiseMapper reports total calendar days ("4 days").  The mismatch
  // is systematic and not actionable, so we skip it to reduce noise.

  if (parsed) {

    // Compare itinerary name (case-insensitive)
    if (
      parsed.itineraryName.toLowerCase() !==
      scraped.itineraryName.toLowerCase()
    ) {
      diffs.push({
        field: "itineraryName",
        dbValue: parsed.itineraryName,
        scrapedValue: scraped.itineraryName,
      });
    }

    // Compare departure port (fuzzy: substring / prefix matching)
    if (!portNamesMatch(parsed.departurePort, scraped.departurePort)) {
      diffs.push({
        field: "departurePort",
        dbValue: parsed.departurePort,
        scrapedValue: scraped.departurePort,
      });
    }
  } else {
    // Title doesn't match expected pattern — compare startLocation directly
    const dbStartLoc = (dbSailing.startLocation || "").trim();
    if (!portNamesMatch(dbStartLoc, scraped.departurePort)) {
      diffs.push({
        field: "departurePort",
        dbValue: dbStartLoc,
        scrapedValue: scraped.departurePort,
      });
    }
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

  // ── 1. Detect new ships ──
  const scrapedShipNames = scrapeResult.ships;
  const newShips = findNewShips(scrapedShipNames, dbShips);

  // ── 2. Build reverse lookup: TopicEntity.id → ship name ──
  const shipNameById = new Map<number, string>();
  for (const [id, ship] of shipById) {
    shipNameById.set(id, ship.title);
  }

  // ── 3. Index DB sailings by key ──
  // Convert DB start dates to the departure port's local timezone so the
  // date portion of the key matches CruiseMapper's local-time dates.
  const dbIndex = new Map<string, DbSailing>();
  for (const ds of dbSailings) {
    const shipName = shipNameById.get(ds.idTopicEntity);
    if (!shipName) continue; // orphan sailing (no matching ship entity)
    // Use startLocation for timezone lookup (departure port stored on Topic)
    const departureTz = ds.startLocation
      ? portTimezone(ds.startLocation)
      : "America/New_York";
    const key = sailingKey(shipName, ds.startDateTime, departureTz);
    if (!dbIndex.has(key)) {
      dbIndex.set(key, ds);
    }
  }

  // ── 4. Index scraped sailings by key ──
  const scrapedIndex = new Map<string, Sailing>();
  for (const ss of scrapeResult.sailings) {
    const key = sailingKey(ss.shipName, ss.departureDate);
    if (!scrapedIndex.has(key)) {
      scrapedIndex.set(key, ss);
    }
  }

  // ── 5. Determine which ships were actually scraped ──
  const scrapedShipNamesLower = new Set(
    scrapedShipNames.map((n) => n.toLowerCase().trim())
  );

  // ── Helper: find a DB sailing by exact key, then ±1 day fuzzy match ──
  function findDbSailing(
    scrapedKey: string
  ): { db: DbSailing; matchedKey: string } | null {
    // Exact match
    if (dbIndex.has(scrapedKey)) {
      return { db: dbIndex.get(scrapedKey)!, matchedKey: scrapedKey };
    }
    // ±1 day fuzzy match (handles embarkation-day vs sailing-day offsets)
    const [shipPart, datePart] = scrapedKey.split("|");
    if (!datePart) return null;
    const d = new Date(datePart + "T00:00:00Z");
    for (const offset of [-1, 1]) {
      const adj = new Date(d);
      adj.setUTCDate(adj.getUTCDate() + offset);
      const adjDate = adj.toISOString().split("T")[0];
      const adjKey = `${shipPart}|${adjDate}`;
      if (dbIndex.has(adjKey)) {
        logger.warn({ scrapedKey, matchedKey: adjKey, offsetDays: offset },
          "Fuzzy ±1 day match used — scraped and DB departure dates differ by %d day(s)", Math.abs(offset));
        return { db: dbIndex.get(adjKey)!, matchedKey: adjKey };
      }
    }
    return null;
  }

  // ── 6. Categorize sailings ──
  const newSailings: NewSailing[] = [];
  const changedSailings: ChangedSailing[] = [];
  const removedSailings: RemovedSailing[] = [];
  let unchangedCount = 0;
  const dbMatched = new Set<string>(); // track DB keys that matched a scraped sailing

  // Match scraped sailings against DB (exact + ±1 day fuzzy)
  for (const [key, sailing] of scrapedIndex) {
    const match = findDbSailing(key);
    if (!match) {
      const [, date] = key.split("|");
      newSailings.push({
        shipName: sailing.shipName,
        departureDate: date,
        sailing,
      });
    } else {
      dbMatched.add(match.matchedKey);
    }
  }

  // Removed sailings: in DB but not matched by any scraped sailing
  for (const [key, dbSailing] of dbIndex) {
    if (!dbMatched.has(key)) {
      const shipName = shipNameById.get(dbSailing.idTopicEntity) ?? "Unknown";
      const shipWasScraped = scrapedShipNamesLower.has(
        shipName.toLowerCase().trim()
      );
      if (shipWasScraped) {
        const [, date] = key.split("|");
        removedSailings.push({
          shipName,
          departureDate: date,
          dbSailing,
        });
      }
    }
  }

  // Changed sailings: matched pairs, compare field-by-field
  for (const [key, scraped] of scrapedIndex) {
    const match = findDbSailing(key);
    if (!match) continue;
    const db = match.db;

    const fieldDiffs = compareSailingFields(db, scraped);
    const portCallDiffs = comparePortCalls(db.portCalls, scraped.ports);

    if (fieldDiffs.length > 0 || portCallDiffs.length > 0) {
      const [, date] = key.split("|");
      changedSailings.push({
        shipName: scraped.shipName,
        departureDate: date,
        dbSailing: db,
        scrapedSailing: scraped,
        fieldDiffs,
        portCallDiffs,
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
