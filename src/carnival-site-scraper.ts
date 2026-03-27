/**
 * Carnival Cruise Line — live itinerary scrape from carnival.com.
 *
 * Uses the public cruise-search JSON API (no auth, no prices):
 *   GET /cruisesearch/api/search?pageSize=100&pageNumber=N
 *
 * Each itinerary result contains:
 *   - leadSailing.schedule[]  — port-by-port times (shared across all sailings)
 *   - sailings[]              — individual departure / arrival dates
 *
 * Sea days are identified by portCode "FS1" (Fun Day At Sea) or by the
 * port name containing "at sea" / "fun day".
 */

import { request } from "undici";
import pino from "pino";
import type { CruiseLineConfig, PortCall, Sailing, ScrapeResult } from "./types";

const logger = pino({ level: process.env.LOG_LEVEL ?? "info" });

const CCL_ORIGIN = "https://www.carnival.com";
const SEARCH_URL = `${CCL_ORIGIN}/cruisesearch/api/search`;
const PAGE_SIZE = 100;

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// ─── API response types ──────────────────────────────────────────────────────

interface CclScheduleEntry {
  id: number;
  day: number;
  date: string;          // ISO "2026-05-01T00:00:00+00:00"
  portCode: string;      // "LGB", "FS1" (sea), "CBK", …
  port: string;          // "Long Beach (Los Angeles)", "Fun Day At Sea", …
  arrive: string | null; // ISO datetime or null
  depart: string | null;
  arriveTimeHMmTt: string | null; // "8:00 AM"
  departTimeHMmTt: string | null; // "3:30 PM"
}

interface CclLeadSailing {
  departureDate: string;  // ISO
  arrivalDate: string;
  embarkPortCode: string;
  schedule: CclScheduleEntry[];
}

interface CclSailing {
  departureDate: string;
  arrivalDate: string;
  sailingId: number;
  sailingURL: string;
}

interface CclItinerary {
  code: string;
  itineraryTitle: string;
  itineraryTitleFormatted: string;
  dur: number;
  shipCode: string;
  shipName: string;
  departurePortCode: string;
  departurePortName: string;
  itineraryURL: string;
  leadSailing: CclLeadSailing;
  sailings: CclSailing[];
}

interface CclSearchResponse {
  results: {
    itineraries: CclItinerary[];
    totalResults: number;
    currentPage: number;
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Parse ISO date string to YYYY-MM-DD. */
function isoToYmd(iso: string): string {
  return iso.slice(0, 10);
}

/** Add n calendar days to a YYYY-MM-DD string. */
function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * Convert Carnival time string "8:00 AM" / "3:30 PM" → "08:00" / "15:30".
 * Returns undefined if input is null/empty.
 */
function to24h(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) return undefined;
  let h = parseInt(m[1], 10);
  const min = m[2];
  const period = m[3].toUpperCase();
  if (period === "PM" && h !== 12) h += 12;
  if (period === "AM" && h === 12) h = 0;
  return `${String(h).padStart(2, "0")}:${min}`;
}

/** Detect sea-day entries (portCode "FS*" or name contains "at sea" / "fun day"). */
function isSeaDayEntry(entry: CclScheduleEntry): boolean {
  if (entry.portCode && /^FS\d*$/i.test(entry.portCode)) return true;
  const lower = entry.port?.toLowerCase() ?? "";
  return lower.includes("at sea") || lower.includes("fun day") || lower.includes("sea day");
}

/**
 * Build a canonical port name from Carnival's `port` field.
 * The API already provides decent names; we just return them as-is.
 */
function portLabel(entry: CclScheduleEntry): string {
  return entry.port ?? "";
}

// ─── API fetch ────────────────────────────────────────────────────────────────

async function fetchPage(pageNumber: number): Promise<CclSearchResponse> {
  const url = `${SEARCH_URL}?pageSize=${PAGE_SIZE}&pageNumber=${pageNumber}`;
  const res = await request(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json",
      "Accept-Language": "en-US,en;q=0.9",
    },
  });
  if (res.statusCode !== 200) {
    throw new Error(`HTTP ${res.statusCode} fetching ${url}`);
  }
  return res.body.json() as Promise<CclSearchResponse>;
}

// ─── Build PortCall[] from schedule + sailing departure date ─────────────────

function buildPortCalls(
  schedule: CclScheduleEntry[],
  departureDate: string  // YYYY-MM-DD of the actual sailing (not leadSailing)
): PortCall[] {
  if (!schedule?.length) return [];

  return schedule.map((entry) => {
    const dayIndex = entry.day - 1; // day 1 = index 0
    const call: PortCall = {
      day: entry.day,
      date: addDays(departureDate, dayIndex),
      port: portLabel(entry),
      isSeaDay: isSeaDayEntry(entry),
    };

    const arr = to24h(entry.arriveTimeHMmTt);
    const dep = to24h(entry.departTimeHMmTt);
    if (arr) call.arrival = arr;
    if (dep) call.departure = dep;

    return call;
  });
}

// ─── Main export ──────────────────────────────────────────────────────────────

export async function scrapeCarnivalOfficialSite(
  config: CruiseLineConfig,
  days: number,
  shipFilter?: string
): Promise<ScrapeResult> {
  const now = new Date();
  const windowStart = new Date(now);
  windowStart.setHours(0, 0, 0, 0);
  const windowEnd = new Date(windowStart);
  windowEnd.setDate(windowEnd.getDate() + days);

  const winStartYmd = windowStart.toISOString().slice(0, 10);
  const winEndYmd = windowEnd.toISOString().slice(0, 10);

  logger.info(
    { days, window: [winStartYmd, winEndYmd] },
    "Carnival.com scrape starting"
  );

  // Step 1 — collect all itineraries across paginated results
  const allItineraries: CclItinerary[] = [];

  const firstPage = await fetchPage(1);
  allItineraries.push(...firstPage.results.itineraries);

  const total = firstPage.results.totalResults;
  const totalPages = Math.ceil(total / PAGE_SIZE);

  logger.info(
    { total, totalPages },
    "Carnival search index loaded (page 1)"
  );

  for (let page = 2; page <= totalPages; page++) {
    await sleep(300);
    const data = await fetchPage(page);
    allItineraries.push(...data.results.itineraries);
    logger.debug(
      { page, fetched: allItineraries.length, total },
      "Carnival search page fetched"
    );
  }

  logger.info(
    { itineraries: allItineraries.length },
    "All Carnival itineraries fetched"
  );

  // Step 2 — build Sailing objects for each sailing in the date window
  const sailings: Sailing[] = [];
  const filterLower = shipFilter?.toLowerCase();

  for (const itin of allItineraries) {
    const shipName = itin.shipName ?? "";
    if (filterLower && shipName.toLowerCase() !== filterLower) continue;

    const schedule = itin.leadSailing?.schedule ?? [];
    if (!schedule.length) continue;

    // Itinerary URL (without query string)
    const itinPath = itin.itineraryURL?.split("?")[0] ?? "";
    const itinUrl = itinPath ? `${CCL_ORIGIN}${itinPath}` : CCL_ORIGIN;

    for (const sail of itin.sailings) {
      // departureDate is ISO e.g. "2026-05-01T00:00:00.000Z"
      const depYmd = isoToYmd(sail.departureDate);
      const retYmd = isoToYmd(sail.arrivalDate);

      if (depYmd < winStartYmd || depYmd > winEndYmd) continue;

      const ports = buildPortCalls(schedule, depYmd);
      if (!ports.length) continue;

      const departureTime = ports[0]?.departure;
      const returnTime = ports[ports.length - 1]?.arrival;

      const sailing: Sailing = {
        shipName,
        departureDate: depYmd,
        returnDate: retYmd,
        duration: itin.dur,
        itineraryName: itin.itineraryTitleFormatted || itin.itineraryTitle,
        departurePort: itin.departurePortName ?? "",
        ports,
        url: itinUrl,
      };
      if (departureTime) sailing.departureTime = departureTime;
      if (returnTime) sailing.returnTime = returnTime;

      sailings.push(sailing);
    }
  }

  sailings.sort((a, b) => {
    const c = a.departureDate.localeCompare(b.departureDate);
    return c !== 0 ? c : a.shipName.localeCompare(b.shipName);
  });

  const uniqueShips = [...new Set(sailings.map((s) => s.shipName))].sort();

  logger.info(
    { sailings: sailings.length, ships: uniqueShips.length },
    "Carnival.com scrape complete"
  );

  return {
    cruiseLine: config.displayName,
    scrapedAt: now.toISOString(),
    windowStart: winStartYmd,
    windowEnd: winEndYmd,
    totalSailings: sailings.length,
    ships: uniqueShips,
    sailings,
  };
}
