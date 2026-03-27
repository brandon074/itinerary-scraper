/**
 * Norwegian Cruise Line — live itinerary scrape from ncl.com (US English).
 *
 * Uses two public sources (no login, no prices):
 *   1. GET /api/browse/v2/itineraries  — all itinerary codes + every sail date
 *   2. GET /cruises/{code}/schedule    — port names, times, ship name, title
 *
 * Port-time format on ncl.com (from <li class="c229_item"> blocks):
 *   "04:00 PM Embark"          → departure-only (Day 1)
 *   "08:00 AM - 05:00 PM"      → arrival–departure range
 *   "07:00 AM Disembark"       → arrival-only (last day)
 *   "08:00 AM Overnight"       → arrival-only (overnight stay)
 *   "04:00 PM"                 → departure-only (single-time row)
 *   (no time span)             → at-sea day
 */

import * as cheerio from "cheerio";
import { request } from "undici";
import pino from "pino";
import type { CruiseLineConfig, PortCall, Sailing, ScrapeResult } from "./types";

const logger = pino({ level: process.env.LOG_LEVEL ?? "info" });

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const NCL_ORIGIN = "https://www.ncl.com";
const BROWSE_ITINERARIES = `${NCL_ORIGIN}/api/browse/v2/itineraries?pageSize=5000`;

const ITINERARY_DATE_TZ = "America/New_York";

// ─── Browse API shape ───────────────────────────────────────────────────────

interface BrowseItineraryRow {
  codes: string[];
  shipCode: string;
  duration: number;
  sailingDates: Array<{ start: number; end: number }>;
}

// ─── Schedule page — JSON blob (ship/title/port list) ───────────────────────

interface NclCompleteItinerary {
  titleData: { title: string; shortTitle: string; seoTitle: string };
  startingLocation: string;
  ship: { code: string; title: string };
  duration: { days: number };
  portsData: {
    portsOfCall: Array<{ code: string; title: string }>;
  };
}

interface RecentlyViewedPayload {
  completeItinerary: NclCompleteItinerary;
}

// ─── Schedule page — HTML port-call rows ────────────────────────────────────

interface ParsedPortRow {
  port: string;      // "Nassau, Bahamas" / "At Sea"
  isSeaDay: boolean;
  arrival?: string;  // "08:00" 24h
  departure?: string;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function msToYmd(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: ITINERARY_DATE_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Convert "04:00 PM" → "16:00", "08:00 AM" → "08:00". */
function to24h(raw: string): string {
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) return raw.trim();
  let h = parseInt(m[1], 10);
  const min = m[2];
  const period = m[3].toUpperCase();
  if (period === "PM" && h !== 12) h += 12;
  if (period === "AM" && h === 12) h = 0;
  return `${String(h).padStart(2, "0")}:${min}`;
}

function normalizeShipTitle(name: string, config: CruiseLineConfig): string {
  const lower = name.toLowerCase();
  for (const [from, to] of Object.entries(config.shipNameAliases)) {
    if (from.toLowerCase() === lower) return to;
  }
  return name;
}

// ─── HTML schedule parser ────────────────────────────────────────────────────

/**
 * Parse the ordered port list with times from a /cruises/{code}/schedule page.
 *
 * Each port is an <li class="c229_item"> containing:
 *   - .e58_text > span          — port name (or "At Sea")
 *   - .c228_list_item           — time row (may use multiple spans, e.g. time + "Overnight")
 *
 * Time string formats:
 *   "04:00 PM Embark"           → departure only (day 1 / embarkation)
 *   "07:00 AM Disembark"        → arrival only   (last day / disembarkation)
 *   "08:00 AM - 05:00 PM"       → arrival - departure
 *   "08:00 AM - 05:00 PM  (Tender Port)" → same with note
 */
function parseSchedulePortRows(html: string): ParsedPortRow[] {
  const $ = cheerio.load(html);
  const rows: ParsedPortRow[] = [];

  $("li.c229_item").each((_, li) => {
    const $li = $(li);

    const portName = $li.find(".e58_text span, .e58_text").first().text().trim();
    if (!portName) return;

    const isSeaDay = portName.toLowerCase().includes("at sea") ||
      portName.toLowerCase().includes("sea day") ||
      portName.toLowerCase().includes("cruising");

    // Use full text of the time row — "Overnight" is often in a sibling span, not the first one.
    const timeRaw = $li
      .find(".c228_list_item")
      .first()
      .text()
      .replace(/\s+/g, " ")
      .trim();

    let arrival: string | undefined;
    let departure: string | undefined;

    if (timeRaw) {
      // "HH:MM AM/PM - HH:MM AM/PM" → arrival–departure
      const rangeMatch = timeRaw.match(
        /^(\d{1,2}:\d{2}\s*[AP]M)\s*-\s*(\d{1,2}:\d{2}\s*[AP]M)/i
      );
      // "HH:MM AM/PM Embark" → departure only
      const embarkMatch = timeRaw.match(/^(\d{1,2}:\d{2}\s*[AP]M)\s+Embark/i);
      // "HH:MM AM/PM Disembark" → arrival only
      const disembarkMatch = timeRaw.match(
        /^(\d{1,2}:\d{2}\s*[AP]M)\s+Disembark/i
      );
      // "HH:MM AM/PM Overnight" → arrival only
      const overnightMatch = timeRaw.match(
        /^(\d{1,2}:\d{2}\s*[AP]M)\s+Overnight/i
      );
      // "HH:MM AM/PM" (standalone) → departure only
      const singleTimeMatch = timeRaw.match(/^(\d{1,2}:\d{2}\s*[AP]M)$/i);

      if (rangeMatch) {
        arrival = to24h(rangeMatch[1]);
        departure = to24h(rangeMatch[2]);
      } else if (embarkMatch) {
        departure = to24h(embarkMatch[1]);
      } else if (disembarkMatch) {
        arrival = to24h(disembarkMatch[1]);
      } else if (overnightMatch) {
        arrival = to24h(overnightMatch[1]);
      } else if (/\bovernight\b/i.test(timeRaw)) {
        // Time + Overnight split across nodes → full row still contains "overnight"
        const firstTime = timeRaw.match(/(\d{1,2}:\d{2}\s*[AP]M)/i);
        if (firstTime) arrival = to24h(firstTime[1]);
      } else if (singleTimeMatch) {
        departure = to24h(singleTimeMatch[1]);
      }
    }

    rows.push({ port: portName, isSeaDay, arrival, departure });
  });

  // If the ship stays at the same port across consecutive days, NCL often shows
  // a single time on day 1 (arrival) and a single time on the last day (departure),
  // with blank time rows in between. Normalize that shape to match PortCall semantics.
  for (let i = 0; i < rows.length; ) {
    const start = i;
    const port = rows[i].port;
    const isSea = rows[i].isSeaDay;
    i++;
    while (i < rows.length && rows[i].port === port && rows[i].isSeaDay === isSea) {
      i++;
    }
    const end = i - 1;
    const runLength = end - start + 1;

    if (runLength >= 2 && !isSea) {
      const first = rows[start];
      // Reclassify first single-time as arrival for multi-day same-port stays.
      if (!first.arrival && first.departure) {
        first.arrival = first.departure;
        delete first.departure;
      }
    }
  }

  return rows;
}

/**
 * Parse the JSON blob embedded in the schedule page for ship/title/port-code data.
 */
function parseScheduleJson(html: string): NclCompleteItinerary | null {
  const $ = cheerio.load(html);
  const raw = $("recently-viewed-cruise-view").attr(
    "data-recently-viewed-cruise"
  );
  if (!raw) return null;
  try {
    return (JSON.parse(raw) as RecentlyViewedPayload).completeItinerary ?? null;
  } catch {
    return null;
  }
}

// ─── Cached detail per itinerary code ────────────────────────────────────────

interface ItineraryDetail {
  itinerary: NclCompleteItinerary;
  portRows: ParsedPortRow[];
}

async function fetchText(url: string): Promise<string> {
  const res = await request(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
    },
  });
  if (res.statusCode !== 200) {
    throw new Error(`HTTP ${res.statusCode} fetching ${url}`);
  }
  return res.body.text();
}

async function loadItineraryDetail(
  code: string
): Promise<ItineraryDetail | null> {
  const url = `${NCL_ORIGIN}/cruises/${encodeURIComponent(code)}/schedule`;
  try {
    const html = await fetchText(url);
    const itinerary = parseScheduleJson(html);
    if (!itinerary) return null;
    const portRows = parseSchedulePortRows(html);
    return { itinerary, portRows };
  } catch (err) {
    logger.debug({ code, err }, "Schedule fetch failed");
    return null;
  }
}

// ─── Build PortCall[] from parsed rows + sail start date ─────────────────────

function buildPortCalls(
  rows: ParsedPortRow[],
  embarkMs: number
): PortCall[] {
  if (rows.length === 0) return [];

  const embarkYmd = msToYmd(embarkMs);
  return rows.map((row, i) => {
    const call: PortCall = {
      day: i + 1,
      date: addDays(embarkYmd, i),
      port: row.port,
      isSeaDay: row.isSeaDay,
    };
    if (row.arrival) call.arrival = row.arrival;
    if (row.departure) call.departure = row.departure;
    return call;
  });
}

// ─── Main export ─────────────────────────────────────────────────────────────

export async function scrapeNclOfficialSite(
  config: CruiseLineConfig,
  days: number,
  shipFilter?: string
): Promise<ScrapeResult> {
  const now = new Date();
  const windowStart = new Date(now);
  windowStart.setHours(0, 0, 0, 0);
  const windowEnd = new Date(windowStart);
  windowEnd.setDate(windowEnd.getDate() + days);

  const winStartMs = windowStart.getTime();
  const winEndMs = windowEnd.getTime();

  logger.info(
    {
      days,
      window: [
        windowStart.toISOString().slice(0, 10),
        windowEnd.toISOString().slice(0, 10),
      ],
    },
    "NCL.com scrape starting"
  );

  // Step 1 — fetch browse index (all itinerary codes + sail dates)
  const browseJson = await fetchText(BROWSE_ITINERARIES);
  const rows = JSON.parse(browseJson) as BrowseItineraryRow[];
  if (!Array.isArray(rows)) {
    throw new Error("Unexpected browse API response (not an array)");
  }

  const allCodes = [...new Set(rows.flatMap((r) => r.codes ?? []))];
  logger.info(
    { templates: rows.length, uniqueCodes: allCodes.length },
    "Browse index loaded"
  );

  // Step 2 — fetch schedule page for every itinerary code (concurrently, 6 at a time)
  const CONCURRENCY = 6;
  const detailCache = new Map<string, ItineraryDetail | null>();

  for (let i = 0; i < allCodes.length; i += CONCURRENCY) {
    const batch = allCodes.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (code) => {
        const d = await loadItineraryDetail(code);
        detailCache.set(code, d);
      })
    );
    logger.debug(
      {
        fetched: Math.min(i + CONCURRENCY, allCodes.length),
        total: allCodes.length,
      },
      "Schedule pages cached"
    );
    await sleep(350);
  }

  // Step 3 — build Sailing objects filtered to the date window
  const sailings: Sailing[] = [];
  const filterLower = shipFilter?.toLowerCase();

  for (const row of rows) {
    if (!row.codes?.length || !row.sailingDates?.length) continue;

    // Find the first code that has detail (most rows have 1–2 codes)
    let detail: ItineraryDetail | null = null;
    let linkCode = row.codes[0];
    for (const code of row.codes) {
      const d = detailCache.get(code);
      if (d) {
        detail = d;
        linkCode = code;
        break;
      }
    }
    if (!detail) continue;

    const shipTitle = normalizeShipTitle(detail.itinerary.ship.title, config);
    if (filterLower && shipTitle.toLowerCase() !== filterLower) continue;

    const itineraryName =
      detail.itinerary.titleData.title?.trim() ||
      detail.itinerary.titleData.seoTitle?.trim() ||
      `${row.duration}-Day Cruise`;

    const durationDays =
      detail.itinerary.duration?.days || row.duration;

    const departurePort =
      detail.itinerary.startingLocation ||
      detail.portRows[0]?.port ||
      "";

    // Each sail date is an independent sailing of the same itinerary
    for (const sd of row.sailingDates) {
      if (sd.start < winStartMs || sd.start > winEndMs) continue;

      const ports = buildPortCalls(detail.portRows, sd.start);
      if (ports.length === 0) continue;

      const departureDate = msToYmd(sd.start);
      const returnDate = msToYmd(sd.end);

      // Copy departure/return times from the first/last port call
      const departureTime = ports[0]?.departure;
      const returnTime = ports[ports.length - 1]?.arrival;

      const sailing: Sailing = {
        shipName: shipTitle,
        departureDate,
        returnDate,
        duration: durationDays,
        itineraryName,
        departurePort,
        ports,
        url: `${NCL_ORIGIN}/cruises/${encodeURIComponent(linkCode)}/schedule`,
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
    "NCL.com scrape complete"
  );

  return {
    cruiseLine: config.displayName,
    scrapedAt: now.toISOString(),
    windowStart: windowStart.toISOString().split("T")[0],
    windowEnd: windowEnd.toISOString().split("T")[0],
    totalSailings: sailings.length,
    ships: uniqueShips,
    sailings,
  };
}
