import * as cheerio from "cheerio";
import { request } from "undici";
import pino from "pino";
import type {
  Ship,
  Sailing,
  PortCall,
  ScrapeResult,
  ItineraryPortMap,
  CruiseLineConfig,
} from "./types";
import { scrapeNclOfficialSite } from "./ncl-site-scraper";
import { scrapeCarnivalOfficialSite } from "./carnival-site-scraper";
import { scrapeLindbladOfficialSite } from "./lindblad-site-scraper";

const logger = pino({ level: process.env.LOG_LEVEL ?? "info" });

const BASE_URL = "https://www.cruisemapper.com";

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DELAY_MS = 1500; // polite delay between full page requests
const AJAX_DELAY_MS = 500; // lighter delay for per-sailing AJAX calls

/** Month abbreviation → 0-based month index. */
const MONTHS: Record<string, number> = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fetch a URL with retry and exponential backoff.
 * Retries on transient errors (network failures, 429, 5xx) up to maxRetries times.
 */
async function fetchWithRetry(
  url: string,
  options: { headers: Record<string, string> },
  maxRetries = 3
): Promise<{ statusCode: number; headers: Record<string, any>; body: any }> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const result = await request(url, options);
      // Retry on 429 (rate limit) or 5xx (server error)
      if (result.statusCode === 429 || result.statusCode >= 500) {
        await result.body.text(); // consume body to free socket
        if (attempt < maxRetries) {
          const delay = Math.min(1000 * Math.pow(2, attempt), 10000);
          logger.debug({ url, statusCode: result.statusCode, attempt, delay }, "Retrying after transient error");
          await sleep(delay);
          continue;
        }
      }
      return result;
    } catch (err) {
      lastError = err as Error;
      if (attempt < maxRetries) {
        const delay = Math.min(1000 * Math.pow(2, attempt), 10000);
        logger.debug({ url, err, attempt, delay }, "Retrying after fetch error");
        await sleep(delay);
      }
    }
  }
  throw lastError ?? new Error(`Failed to fetch ${url} after ${maxRetries} retries`);
}

async function fetchPage(url: string, maxRedirects = 5): Promise<string> {
  logger.debug({ url }, "Fetching page");
  let currentUrl = url;

  for (let i = 0; i <= maxRedirects; i++) {
    const { statusCode, headers, body } = await fetchWithRetry(currentUrl, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
    });

    if (statusCode >= 300 && statusCode < 400) {
      const location = headers.location as string | undefined;
      if (!location) throw new Error(`HTTP ${statusCode} with no Location header fetching ${currentUrl}`);
      // Consume the body to free the socket
      await body.text();
      // Resolve relative redirects
      currentUrl = location.startsWith("http")
        ? location
        : new URL(location, currentUrl).href;
      logger.debug({ from: url, to: currentUrl, statusCode }, "Following redirect");
      continue;
    }

    if (statusCode !== 200) {
      throw new Error(`HTTP ${statusCode} fetching ${currentUrl}`);
    }

    return body.text();
  }

  throw new Error(`Too many redirects (${maxRedirects}) fetching ${url}`);
}

/**
 * Fetch the per-sailing schedule via CruiseMapper's AJAX endpoint.
 * Returns the HTML fragment from the JSON response, or null on failure.
 */
async function fetchSailingSchedule(
  dataRowId: string,
  refererUrl: string
): Promise<string | null> {
  const url = `${BASE_URL}/ships/cruise.json?id=${dataRowId}`;
  try {
    const { statusCode, body } = await fetchWithRetry(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json, text/javascript, */*; q=0.01",
        "Accept-Language": "en-US,en;q=0.9",
        "X-Requested-With": "XMLHttpRequest",
        Referer: refererUrl,
      },
    }, 2);
    if (statusCode !== 200) {
      logger.debug({ url, statusCode }, "AJAX sailing fetch failed");
      return null;
    }
    const json = JSON.parse(await body.text());
    return json.result ?? null;
  } catch (err) {
    logger.debug({ url, err }, "AJAX sailing fetch error");
    return null;
  }
}

/**
 * Parse the HTML fragment returned by the per-sailing AJAX endpoint into
 * a PortCall array with exact dates, ports, and times.
 *
 * The HTML contains a <table class="cruiseExpand"> with rows like:
 *   <td class="date">19 Feb 15:30</td>
 *   <td class="text">...<strong>Departing</strong>...<a>Port Name</a>...</td>
 */
function parseSailingScheduleHtml(
  html: string,
  sailingDeparture: Date
): PortCall[] {
  const $ = cheerio.load(html);
  const calls: PortCall[] = [];
  const fmtDate = (d: Date) => d.toISOString().split("T")[0];

  const rows = $("table.cruiseExpand tbody tr").toArray();
  if (rows.length === 0) return [];

  // Determine the year from the sailing departure
  const baseYear = sailingDeparture.getFullYear();
  let lastDate: Date | null = null;

  for (const row of rows) {
    const dateCell = $(row).find("td.date").text().trim();
    const textCell = $(row).find("td.text");

    // Parse date/time from three formats:
    //   "19 Feb 15:30"                    — single time (departing/arriving)
    //   "21 Feb 08:00 - 16:00"            — same-day arrival/departure range
    //   "20 Apr 13:30 - 22 Apr 17:00"     — multi-day port stay range
    const dateMatch = dateCell.match(
      /(\d{1,2})\s+(\w{3})(?:\s+(\d{2}:\d{2}))?(?:\s*-\s*(?:(\d{1,2})\s+(\w{3})\s+)?(\d{2}:\d{2}))?/
    );
    if (!dateMatch) continue;

    const day = parseInt(dateMatch[1], 10);
    const month = MONTHS[dateMatch[2]];
    if (month === undefined) continue;

    let portDate = new Date(baseYear, month, day);
    // Handle year rollover: ensure dates are monotonically non-decreasing.
    // Check against both the sailing departure and the previous port date
    // to handle long cruises that span multiple months across a year boundary.
    const refDate = lastDate ?? sailingDeparture;
    if (portDate < refDate) {
      portDate = new Date(portDate.getFullYear() + 1, month, day);
    }
    lastDate = portDate;

    const time1 = dateMatch[3]; // arrival time or departure-only time
    const depDayStr = dateMatch[4]; // departure day (multi-day range only)
    const depMonthStr = dateMatch[5]; // departure month (multi-day range only)
    const time2 = dateMatch[6]; // departure time

    // Determine port type from icons/text
    const isDeparting = textCell.find("strong").text().includes("Departing");
    const isArriving = textCell.find("strong").text().includes("Arriving");

    // Extract port name from the first non-hotel link
    const portLink = textCell
      .find('a[href*="/ports/"]')
      .first();
    const portName = portLink.text().trim() || textCell.text().replace(/hotels/g, "").trim();

    if (!portName) continue;

    const dayNum =
      Math.round(
        (portDate.getTime() - sailingDeparture.getTime()) / 86400000
      ) + 1;

    // ── Multi-day port stay (e.g. "20 Apr 13:30 - 22 Apr 17:00") ──
    // The ship arrives on the first date and departs on the second date.
    // Generate: arrival-day entry (arrival time only), intermediate in-port
    // days, and departure-day entry (departure time only) so fillSeaDays
    // doesn't incorrectly insert "At Sea" days during the stay.
    if (depDayStr && depMonthStr && !isDeparting && !isArriving) {
      const depDayNum = parseInt(depDayStr, 10);
      const depMonthNum = MONTHS[depMonthStr];
      if (depMonthNum !== undefined) {
        let depDate = new Date(portDate.getFullYear(), depMonthNum, depDayNum);
        if (depDate < portDate) {
          depDate = new Date(depDate.getFullYear() + 1, depMonthNum, depDayNum);
        }

        const stayDays = Math.round(
          (depDate.getTime() - portDate.getTime()) / 86400000
        );

        // Day 1 of stay: arrival only (ship stays overnight)
        const arrivalCall: PortCall = {
          day: dayNum,
          date: fmtDate(portDate),
          port: portName,
        };
        if (time1) arrivalCall.arrival = time1;
        calls.push(arrivalCall);

        // Intermediate in-port days (no times — ship is docked all day)
        for (let d = 1; d < stayDays; d++) {
          const midDate = new Date(portDate);
          midDate.setDate(midDate.getDate() + d);
          calls.push({
            day: dayNum + d,
            date: fmtDate(midDate),
            port: portName,
          });
        }

        // Last day of stay: departure only
        const departureCall: PortCall = {
          day: dayNum + stayDays,
          date: fmtDate(depDate),
          port: portName,
        };
        if (time2) departureCall.departure = time2;
        calls.push(departureCall);

        lastDate = depDate;
        continue;
      }
    }

    // ── Single-day entry (departing, arriving, or same-day port call) ──
    const call: PortCall = {
      day: dayNum,
      date: fmtDate(portDate),
      port: portName,
    };

    if (isDeparting) {
      call.departure = time1;
    } else if (isArriving) {
      call.arrival = time1;
    } else {
      // Intermediate port: time1 = arrival, time2 = departure
      if (time1) call.arrival = time1;
      if (time2) call.departure = time2;
    }

    calls.push(call);
  }

  return calls;
}

// ---------------------------------------------------------------------------
// Ship list
// ---------------------------------------------------------------------------

/**
 * Scrape a cruise line's fleet page to get all active ship names and URLs.
 * Active ships are identified by not appearing in the "Former" section.
 */
export async function scrapeShipList(config: CruiseLineConfig): Promise<Ship[]> {
  const fleetUrl = `${BASE_URL}${config.fleetPath}`;
  const html = await fetchPage(fleetUrl);
  const $ = cheerio.load(html);
  const ships: Ship[] = [];

  // Non-ship link text that appears on CruiseMapper ship pages
  const EXCLUDED_NAMES = new Set([
    "review",
    "reviews",
    "itineraries",
    "itinerary",
    "deck plans",
    "deck plan",
    "cabins",
    "webcam",
    "news",
    "photos",
  ]);

  const linkSelector = `a[href*='/ships/${config.shipLinkPrefix}']`;
  const retiredSlugs = new Set<string>();

  // Find the "Former" heading — typically an h2/h3/h4
  let formerHeading: cheerio.Cheerio<any> | null = null;
  $("h2, h3, h4").each((_i, el) => {
    if (config.formerHeadingPattern.test($(el).text())) {
      formerHeading = $(el);
      return false; // break
    }
  });

  if (formerHeading) {
    // Collect all ship links in siblings after the heading
    (formerHeading as cheerio.Cheerio<any>)
      .nextAll()
      .find(linkSelector)
      .each((_i, el) => {
        const href = $(el).attr("href") ?? "";
        const m = href.match(config.shipSlugPattern);
        if (m) retiredSlugs.add(m[1]);
      });
    // Also check direct links in nextAll (not just descendants)
    (formerHeading as cheerio.Cheerio<any>)
      .nextAll(linkSelector)
      .each((_i, el) => {
        const href = $(el).attr("href") ?? "";
        const m = href.match(config.shipSlugPattern);
        if (m) retiredSlugs.add(m[1]);
      });
  }

  // Fallback: also mark ships as retired if the nearby text mentions
  // scrapped/sold/retired keywords
  $(linkSelector).each((_i, el) => {
    const href = $(el).attr("href") ?? "";
    const slugMatch = href.match(config.shipSlugPattern);
    if (!slugMatch) return;
    const parent = $(el).parent();
    const parentText = parent.text().toLowerCase();
    if (
      parentText.includes("scrapped") ||
      parentText.includes("sold for scrap")
    ) {
      retiredSlugs.add(slugMatch[1]);
    }
  });

  logger.debug(
    { retiredSlugs: retiredSlugs.size, slugs: [...retiredSlugs] },
    "Retired ship slugs detected"
  );

  // CruiseMapper lists ships as links within the fleet table/list
  $(linkSelector).each((_i, el) => {
    const href = $(el).attr("href");
    let name = $(el).text().trim();

    if (!href || !name || name.length < 3) return;

    // Filter out navigation links (Review, Itineraries, etc.)
    if (EXCLUDED_NAMES.has(name.toLowerCase())) return;

    // Only include ship detail pages matching the slug pattern
    const match = href.match(config.shipSlugPattern);
    if (!match) return;

    // Ship name prefix filter (if configured)
    if (config.shipNamePrefix && !name.startsWith(config.shipNamePrefix)) return;

    // Exclusion filter (e.g. "(Australia)" for Carnival)
    if (config.shipNameExclusions.some((excl) => name.includes(excl))) return;

    // Normalize display name: prepend prefix if missing (e.g. "Lirica" → "MSC Lirica")
    if (config.shipDisplayPrefix && !name.startsWith(config.shipDisplayPrefix)) {
      name = config.shipDisplayPrefix + name;
    }

    // Apply ship name aliases (e.g. "Carnival Destiny (now Sunshine)" → "Carnival Sunshine")
    if (config.shipNameAliases[name]) {
      name = config.shipNameAliases[name];
    }

    // Avoid duplicate entries (same slug or same normalized name already added)
    const slug = match[1];
    if (ships.some((s) => s.slug === slug || s.name === name)) return;

    const active =
      !retiredSlugs.has(slug) && !config.knownRetiredNames.has(name.toLowerCase());

    ships.push({
      name,
      slug,
      url: href.startsWith("http") ? href : `${BASE_URL}${href}`,
      active,
    });
  });

  // Append any additional ships that aren't linked from the fleet page
  for (const extra of config.additionalShips) {
    if (!ships.some((s) => s.slug === extra.slug || s.name === extra.name)) {
      ships.push({
        name: extra.name,
        slug: extra.slug,
        url: extra.url.startsWith("http") ? extra.url : `${BASE_URL}${extra.url}`,
        active: true,
      });
    }
  }

  const activeCount = ships.filter((s) => s.active).length;
  logger.info(
    { total: ships.length, active: activeCount },
    "Found ships"
  );
  return ships;
}

// ---------------------------------------------------------------------------
// Itinerary type → ports mapping
// ---------------------------------------------------------------------------

// KNOWN_PORTS is now per-line, provided via CruiseLineConfig.knownPorts

/**
 * Normalize an itinerary name to a map key.
 * "Western Caribbean" → "western caribbean"
 */
/** Known European ports/cities for detecting transatlantic crossings. */
const EUROPEAN_PORTS = new Set([
  "barcelona", "southampton", "civitavecchia", "rome", "naples", "venice",
  "marseille", "lisbon", "malaga", "cadiz", "alicante", "piraeus", "athens",
  "amsterdam", "copenhagen", "dublin", "reykjavik", "dover", "hamburg",
  "le havre", "ponta delgada", "funchal",
]);

/** Known US/Caribbean home ports for detecting transatlantic crossings. */
const US_HOME_PORTS = new Set([
  "port canaveral", "miami", "fort lauderdale", "galveston", "tampa",
  "new orleans", "new york", "baltimore", "norfolk", "charleston",
  "mobile", "jacksonville", "san juan", "long beach", "seattle",
]);

function itineraryKey(name: string): string {
  let key = name.toLowerCase();

  // Strip leading "round-trip" or "one-way"
  const isOneWay = /^one-way/i.test(key);
  key = key.replace(/^round-trip\s*/i, "");
  key = key.replace(/^one-way\s*/i, "");

  // For "from X to Y" patterns, detect transatlantic crossings by checking
  // if one city is in the US/Caribbean and the other is in Europe.
  const fromToMatch = key.match(/^from\s+(.+?)\s+to\s+(.+)$/i);
  if (fromToMatch && isOneWay) {
    const fromCity = fromToMatch[1].trim();
    const toCity = fromToMatch[2].trim();
    const fromIsUS = US_HOME_PORTS.has(fromCity);
    const toIsUS = US_HOME_PORTS.has(toCity);
    const fromIsEU = EUROPEAN_PORTS.has(fromCity);
    const toIsEU = EUROPEAN_PORTS.has(toCity);

    if ((fromIsUS && toIsEU) || (fromIsEU && toIsUS)) {
      return "transatlantic";
    }
    // Generic one-way — use the destination as a hint
    return "repositioning";
  }

  // Strip "from <City> to <City>" pattern (for non-one-way)
  if (fromToMatch) {
    key = fromToMatch[2];
  }

  // Strip trailing "from <Port>" (e.g. "southern caribbean from port canaveral")
  key = key.replace(/\s+from\s+[\w\s]+$/i, "");

  return key.trim();
}

/** A single scraped port stop with date/time detail. */
interface ScrapedPortStop {
  datePart: string; // "DD Mon" e.g. "08 Feb"
  port: string;
  arrival?: string; // "HH:MM"
  departure?: string; // "HH:MM"
  isDeparting?: boolean; // home port departure
  isArriving?: boolean; // home port arrival
}

/**
 * Parse ALL day-by-day port schedules from the ship page HTML.
 * CruiseMapper shows detailed schedules in HTML tables for multiple
 * itinerary types:
 *
 *   1. The "current cruise" block at the top (e.g. Eastern Caribbean)
 *   2. Inaugural / historical itinerary blocks (e.g. Western Caribbean,
 *      Transatlantic, etc.) further down the page.
 *
 * Each schedule table has rows with two cells:
 *   Cell 0 (Date/Time): "08 Feb 15:30" or "10 Feb 08:00 - 17:00"
 *   Cell 1 (Port):      "Departing from Miami, Florida" or "Cozumel, Mexico"
 *
 * We parse each schedule table, determine its itinerary type from the
 * heading text above it, and return a Map keyed by itinerary type so that
 * every sailing can look up its own schedule template with real times.
 */
function parseAllItinerarySchedules($: cheerio.CheerioAPI, bodyText: string): {
  /** Map of itinerary key → detailed schedule stops */
  schedulesByType: Map<string, ScrapedPortStop[]>;
  /** Flat port-name lists per itinerary key (for fallback matching) */
  portsByType: Map<string, string[]>;
} {
  // Words that indicate the end of a port name (UI/page junk that bleeds in)
  const PORT_NAME_STOP_WORDS =
    /\s+(?:hotels?|cruises?|flights?|deals?|reviews?|photos?|news|weather|webcam|map|port\s+info)\b.*$/i;

  /** Clean a port name extracted from port cell text. */
  function cleanPortName(raw: string): string {
    return raw
      .trim()
      .replace(/[\s,]+$/, "")
      .replace(PORT_NAME_STOP_WORDS, "")
      .trim();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Step 1: Find all schedule tables on the page.
  // A schedule table has a header row "Date / Time | Port" and data rows
  // with date/time patterns like "08 Feb 15:30" in the first cell.
  // ─────────────────────────────────────────────────────────────────────────

  interface ScheduleTable {
    stops: ScrapedPortStop[];
    /** The HTML element for the table (for context lookback). */
    tableEl: any;
  }

  const scheduleTables: ScheduleTable[] = [];

  $("table").each((_tableIdx, tableEl) => {
    const rows = $(tableEl).find("tr").toArray();
    if (rows.length < 2) return; // need header + at least 1 data row

    // Check if first row looks like a schedule header ("Date / Time | Port")
    const headerText = $(rows[0]).text().trim();
    if (!/date\s*\/?\s*time/i.test(headerText)) return;

    const stops: ScrapedPortStop[] = [];

    for (let i = 1; i < rows.length; i++) {
      const cells = $(rows[i]).find("td").toArray();
      if (cells.length < 2) continue;

      const dateTimeText = $(cells[0]).text().trim();
      const portText = cleanPortName($(cells[1]).text().trim());
      if (!portText || portText.length < 3) continue;

      // Parse date/time cell — three possible formats:
      //   "08 Feb 15:30"          → single time (departing or arriving)
      //   "10 Feb 08:00 - 17:00"  → arrival-departure range
      //   "10 Feb 08:00-17:00"    → arrival-departure range (no spaces)
      const rangeMatch = dateTimeText.match(
        /^(\d{1,2}\s+[A-Z][a-z]{2})\s+(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/
      );
      const singleMatch = dateTimeText.match(
        /^(\d{1,2}\s+[A-Z][a-z]{2})\s+(\d{2}:\d{2})$/
      );

      if (rangeMatch) {
        // Intermediate port with arrival and departure times
        stops.push({
          datePart: rangeMatch[1],
          port: portText,
          arrival: rangeMatch[2],
          departure: rangeMatch[3],
        });
      } else if (singleMatch) {
        // Departing or arriving — check port text
        const isDeparting = /^departing\b/i.test(portText);
        const isArriving = /^arriving\b/i.test(portText);

        // Extract actual port name from "Departing from Miami, Florida"
        let actualPort = portText;
        if (isDeparting) {
          actualPort = cleanPortName(
            portText.replace(/^departing\s+(?:from\s+)?/i, "")
          );
        } else if (isArriving) {
          actualPort = cleanPortName(
            portText.replace(/^arriving\s+(?:in\s+)?/i, "")
          );
        }

        if (actualPort.length < 3) continue;

        if (isDeparting) {
          stops.push({
            datePart: singleMatch[1],
            port: actualPort,
            departure: singleMatch[2],
            isDeparting: true,
          });
        } else if (isArriving) {
          stops.push({
            datePart: singleMatch[1],
            port: actualPort,
            arrival: singleMatch[2],
            isArriving: true,
          });
        } else {
          // Single time but not departing/arriving — treat as arrival-only
          stops.push({
            datePart: singleMatch[1],
            port: actualPort,
            arrival: singleMatch[2],
          });
        }
      }
    }

    if (stops.length >= 2) {
      scheduleTables.push({ stops, tableEl });
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Step 2: Determine the itinerary type for each schedule table.
  // We look at the text of preceding sibling elements (paragraphs,
  // headings) to find patterns like:
  //   "current cruise is a 7 days, round-trip Eastern Caribbean"
  //   "Inaugural 7-day Western Caribbean itinerary"
  // ─────────────────────────────────────────────────────────────────────────

  const schedulesByType = new Map<string, ScrapedPortStop[]>();
  const portsByType = new Map<string, string[]>();

  // Patterns to extract itinerary type from heading/context text
  const headingPatterns = [
    // "current cruise is a 7 days, round-trip Eastern Caribbean"
    /(?:current\s+(?:cruise|itinerary))[^]*?(\d+\s+days?,\s*(?:round-trip|one-way)\s+[A-Za-z\s&-]+)/i,
    // "Inaugural 7-day Western Caribbean itinerary"
    /(\d+-day\s+[A-Za-z\s&-]+?)\s*itinerary/i,
    // "7 days, round-trip Western Caribbean"
    /(\d+\s+days?,\s*(?:round-trip|one-way)\s+[A-Za-z\s&-]+)/i,
    // "7-day Eastern Caribbean and Bahamas"
    /(\d+-day\s+[A-Za-z\s&-]+)/i,
    // "14-day Transatlantic crossing"
    /(\d+-day\s+\w+)\s*crossing/i,
  ];

  for (let tableIdx = 0; tableIdx < scheduleTables.length; tableIdx++) {
    const { stops, tableEl } = scheduleTables[tableIdx];
    // ── Try 1: Look at only the immediately preceding sibling ──
    // This is usually the <p> tag with "Inaugural 7-day Western Caribbean
    // itinerary" or similar. We check only the first prev sibling to avoid
    // picking up headings from earlier tables.
    let typeKey = "";
    const immediatePrev = $(tableEl).prev();
    if (immediatePrev.length > 0) {
      const prevText = immediatePrev.text().trim();
      for (const pattern of headingPatterns) {
        const headingMatch = prevText.match(pattern);
        if (headingMatch) {
          const parsed = parseItineraryText(headingMatch[1]);
          typeKey = itineraryKey(parsed.itineraryName);
          break;
        }
      }
    }

    // ── Try 2: Infer from port names (most reliable for Caribbean) ──
    if (!typeKey) {
      const portNames = stops
        .filter((s) => !s.isDeparting && !s.isArriving)
        .map((s) => s.port.toLowerCase())
        .join(" ");
      // Port-based inference — order matters! Check specific combos first.
      const hasGrandTurk = portNames.includes("grand turk");
      const hasAmberCove = portNames.includes("amber cove");
      const hasCelebrationKey = portNames.includes("celebration key");
      const hasNassau = portNames.includes("nassau");
      const hasCozumel = portNames.includes("cozumel");
      const hasRoatan = portNames.includes("roatan");
      const hasCostaMaya = portNames.includes("costa maya");
      const hasHalfMoon = portNames.includes("half moon");

      if (hasCozumel || hasRoatan || hasCostaMaya)
        typeKey = "western caribbean";
      else if (hasGrandTurk || hasAmberCove)
        typeKey = "eastern caribbean"; // Grand Turk/Amber Cove = Eastern (even with Celebration Key)
      else if (hasCelebrationKey || hasHalfMoon || portNames.includes("freeport") || portNames.includes("bimini"))
        typeKey = "the bahamas"; // Bahamas-only ports (no Eastern markers)
      else if (hasNassau && !hasGrandTurk && !hasAmberCove)
        typeKey = "the bahamas"; // Nassau alone (without Eastern markers) = Bahamas
      else if (portNames.includes("southampton") || portNames.includes("funchal") || portNames.includes("tenerife") || portNames.includes("ponta delgada"))
        typeKey = "transatlantic";
      else if (portNames.includes("moreton") || portNames.includes("tangalooma"))
        typeKey = "tangalooma - moreton island";
      else if (portNames.includes("cabo san lucas") || portNames.includes("mazatlan") || portNames.includes("puerto vallarta"))
        typeKey = "mexican riviera";
      else if (portNames.includes("honolulu") || portNames.includes("maui") || portNames.includes("kauai"))
        typeKey = "hawaii";
      else if (portNames.includes("ensenada") || portNames.includes("catalina"))
        typeKey = "baja mexico";
      else if (portNames.includes("curacao") || portNames.includes("bonaire") || portNames.includes("aruba"))
        typeKey = "southern caribbean";
      else if (portNames.includes("bermuda") || portNames.includes("king"))
        typeKey = "bermuda";
    }

    // ── Try 3: Broader heading context (up to 3 preceding siblings) ──
    if (!typeKey) {
      let contextText = "";
      let el = $(tableEl).prev();
      for (let i = 0; i < 3 && el.length > 0; i++) {
        contextText = el.text().trim() + " " + contextText;
        el = el.prev();
      }
      // Also check parent's preceding siblings (tables may be nested)
      const parent = $(tableEl).parent();
      if (parent.length > 0) {
        let parentPrev = parent.prev();
        for (let i = 0; i < 2 && parentPrev.length > 0; i++) {
          contextText = parentPrev.text().trim() + " " + contextText;
          parentPrev = parentPrev.prev();
        }
      }
      for (const pattern of headingPatterns) {
        const headingMatch = contextText.match(pattern);
        if (headingMatch) {
          const parsed = parseItineraryText(headingMatch[1]);
          typeKey = itineraryKey(parsed.itineraryName);
          break;
        }
      }
    }

    if (!typeKey) {
      typeKey = `unknown-${tableIdx}`;
    }

    logger.debug(
      {
        typeKey,
        stops: stops.length,
        ports: stops
          .filter((s) => !s.isDeparting && !s.isArriving)
          .map((s) => s.port),
      },
      "Parsed schedule table"
    );

    // If we already have a schedule for this key, keep the one with more
    // intermediate ports (the more detailed template is better).
    const existing = schedulesByType.get(typeKey);
    const existingIntermediateCount = existing
      ? existing.filter((s) => !s.isDeparting && !s.isArriving).length
      : 0;
    const newIntermediateCount = stops.filter(
      (s) => !s.isDeparting && !s.isArriving
    ).length;

    if (!existing || newIntermediateCount > existingIntermediateCount) {
      schedulesByType.set(typeKey, stops);

      // Build flat port name list for this type
      const portNameList: string[] = [];
      for (const stop of stops) {
        if (stop.isDeparting || stop.isArriving) continue;
        if (!portNameList.includes(stop.port)) portNameList.push(stop.port);
      }
      portsByType.set(typeKey, portNameList);
    }
  }

  return { schedulesByType, portsByType };
}

/**
 * Extract port-to-itinerary mappings from the descriptive text on a ship page.
 * Looks for patterns like:
 *   "Eastern Caribbean itineraries visit Port1, Port2, and Port3"
 *   "Western Caribbean: Port1, Port2"
 */
function parseDescriptivePortMappings(bodyText: string): ItineraryPortMap {
  const portMap: ItineraryPortMap = new Map();

  const descRegex =
    /((?:Eastern|Western|Southern|Northern)\s+Caribbean|Mexican\s+Riviera|Baja\s+Mexico|(?:The\s+)?Bahamas|Hawaii|Bermuda|Alaska|Panama|Mediterranean|Transatlantic|New\s+Zealand|South\s+Pacific|Great\s+Barrier\s+Reef|Vanuatu\s+New\s+Caledonia|Fiji)\s+(?:itinerar(?:y|ies)|route|routes|cruise|cruises)?\s*(?:include|visit|feature|stop at|call at|:)\s+([^.;]+)/gi;

  let match: RegExpExecArray | null;
  while ((match = descRegex.exec(bodyText)) !== null) {
    const region = match[1].trim().toLowerCase();
    const portsText = match[2];
    // Expand "Country (City1, City2)" patterns to individual port entries.
    const segments = portsText.split(/\s+and\s+/i);
    const ports: string[] = [];
    for (const seg of segments) {
      const parenMatch = seg.match(/^([A-Za-z\s]+?)\s*\(([^)]+)\)$/);
      if (parenMatch) {
        const country = parenMatch[1].trim();
        const cities = parenMatch[2].split(/,\s*/);
        for (const city of cities) {
          const c = city.trim();
          if (c.length > 1) ports.push(`${c}, ${country}`);
        }
      } else {
        const parts = seg.split(/,\s*/);
        for (const p of parts) {
          const trimmed = p.replace(/^\s*(?:also\s+)?/, "").trim();
          if (trimmed.length > 2 && !/^(?:the|with|from|to)$/i.test(trimmed)) {
            ports.push(trimmed);
          }
        }
      }
    }
    if (ports.length > 0) {
      portMap.set(region, ports);
    }
  }

  return portMap;
}

// ---------------------------------------------------------------------------
// Sailing schedule parsing
// ---------------------------------------------------------------------------

/**
 * Parse a date string like "2026 Feb 14" into a Date object.
 */
function parseCruiseMapperDate(dateStr: string): Date | null {
  const cleaned = dateStr.replace(/\s+/g, " ").trim();
  const d = new Date(cleaned);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * Parse itinerary text like "5 days, round-trip Western Caribbean"
 * Returns { duration, itineraryName }
 */
function parseItineraryText(text: string): {
  duration: number;
  itineraryName: string;
} {
  const durationMatch = text.match(/(\d+)\s*days?/i);
  const duration = durationMatch ? parseInt(durationMatch[1], 10) : 0;

  // Remove the "X days, " prefix to get the itinerary name
  const itineraryName = text
    .replace(/^\d+\s*days?,?\s*/i, "")
    .replace(/^round-trip\s*/i, "")
    .trim();

  return { duration, itineraryName };
}

/**
 * Merge a scraped port list with KNOWN_PORTS for the same itinerary key.
 * Adds any known ports that aren't already in the scraped list (fuzzy match
 * on port name substring to avoid duplicates like "Cozumel, Mexico" vs
 * "Cozumel, Mexico, Riviera Maya").
 */
/**
 * Merge scraped port names with KNOWN_PORTS, using KNOWN_PORTS ordering.
 *
 * The result is ordered according to KNOWN_PORTS sequence, with scraped
 * ports placed first (so they survive maxPorts trimming) and any injected
 * KNOWN_PORTS entries appended at the end.  This ensures that when
 * buildPortCallsFromList limits to N ports, the ship's actual scraped
 * ports take priority over generic KNOWN_PORTS entries.
 */
function mergeWithKnownPorts(key: string, scrapedPorts: string[], knownPortsDb: Record<string, string[]>): string[] {
  // Find matching knownPortsDb entry (exact then partial)
  let knownPorts = knownPortsDb[key];
  if (!knownPorts) {
    for (const [dbKey, dbPorts] of Object.entries(knownPortsDb)) {
      if (key.includes(dbKey) || dbKey.includes(key)) {
        knownPorts = dbPorts;
        break;
      }
    }
  }
  if (!knownPorts || knownPorts.length === 0) return scrapedPorts;

  // Pass 1: build ordered list of scraped ports using KNOWN_PORTS sequence.
  const used = new Set<number>();
  const scrapedOrdered: string[] = [];
  const injected: string[] = [];

  for (const knownPort of knownPorts) {
    const knownCity = knownPort.toLowerCase().split(",")[0].trim();
    const matchIdx = scrapedPorts.findIndex((p, idx) => {
      if (used.has(idx)) return false;
      const pCity = p.toLowerCase().split(",")[0].trim();
      if (pCity === knownCity) return true;
      // Only use substring matching when both names are long enough to avoid
      // false positives (e.g. "San" matching "San Juan" and "San Francisco")
      if (pCity.length < 4 || knownCity.length < 4) return false;
      return pCity.includes(knownCity) || knownCity.includes(pCity);
    });
    if (matchIdx >= 0) {
      scrapedOrdered.push(scrapedPorts[matchIdx]);
      used.add(matchIdx);
    } else {
      // Unmatched KNOWN_PORTS entry — append after all scraped ports
      injected.push(knownPort);
    }
  }

  // Append any scraped ports that weren't matched to a known port
  for (let i = 0; i < scrapedPorts.length; i++) {
    if (!used.has(i)) {
      scrapedOrdered.push(scrapedPorts[i]);
    }
  }

  // Scraped first (survive maxPorts cap), injected after
  return [...scrapedOrdered, ...injected];
}

/**
 * Fill in "At Sea" entries for any dates between port calls where the ship
 * has no scheduled stop. Gaps of 1+ days between consecutive entries become
 * sea days. The function works with the existing PortCall list and inserts
 * new entries in chronological order.
 */
function fillSeaDays(calls: PortCall[]): PortCall[] {
  if (calls.length < 2) return calls;

  // Ensure all entries have dates to work with
  const dated = calls.filter((c) => c.date);
  if (dated.length < 2) return calls;

  const result: PortCall[] = [];
  for (let i = 0; i < calls.length; i++) {
    result.push(calls[i]);

    // Look ahead to the next entry with a date
    if (!calls[i].date) continue;
    const nextIdx = calls.slice(i + 1).findIndex((c) => c.date);
    if (nextIdx === -1) continue;
    const next = calls[i + 1 + nextIdx];

    const currentDate = new Date(calls[i].date + "T00:00:00");
    const nextDate = new Date(next.date! + "T00:00:00");

    // Insert sea days for each missing date between current and next
    const gapMs = nextDate.getTime() - currentDate.getTime();
    const gapDays = Math.round(gapMs / 86400000);

    for (let d = 1; d < gapDays; d++) {
      const seaDate = new Date(currentDate);
      seaDate.setDate(seaDate.getDate() + d);
      result.push({
        day: calls[i].day + d,
        date: seaDate.toISOString().split("T")[0],
        port: "At Sea",
        isSeaDay: true,
      });
    }
  }

  return result;
}

/**
 * Look up ports for a sailing using a multi-tier fallback chain:
 *
 *   1. Scraped detailed schedule — look up by itinerary type key in the
 *      schedulesByType map. This provides real dates and times scraped from
 *      the page. The schedule is used as a *template* and re-anchored to the
 *      sailing's actual departure date.
 *   2. Scraped descriptive port map (partial type match) — dates only
 *   3. KNOWN_PORTS database (exact / partial key) — dates only
 *
 * Tier 1 is tried first with exact key, then with fuzzy matching.
 * Schedules are augmented with KNOWN_PORTS to catch missing stops (e.g.
 * Celebration Key) that the scraped template may omit.
 */
function buildPortCalls(
  sailing: {
    itineraryName: string;
    departurePort: string;
    duration: number;
    departureDate: Date;
  },
  schedulesByType: Map<string, ScrapedPortStop[]>,
  portsByType: Map<string, string[]>,
  portMap: ItineraryPortMap,
  knownPortsDb: Record<string, string[]>
): PortCall[] {
  const key = itineraryKey(sailing.itineraryName);

  // Build the raw port calls, fill in sea days, and ensure chronological order.
  const raw = buildPortCallsRaw(sailing, key, schedulesByType, portsByType, portMap, knownPortsDb);
  const filled = fillSeaDays(raw);
  filled.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
  return filled;
}

/** Internal: build port calls without sea-day filling. */
function buildPortCallsRaw(
  sailing: {
    itineraryName: string;
    departurePort: string;
    duration: number;
    departureDate: Date;
  },
  key: string,
  schedulesByType: Map<string, ScrapedPortStop[]>,
  portsByType: Map<string, string[]>,
  portMap: ItineraryPortMap,
  knownPortsDb: Record<string, string[]>
): PortCall[] {
  const isOneWay = /one-?way|repositioning/i.test(sailing.itineraryName);

  // ── Tier 1: scraped detailed schedule — exact key match ──────────────
  let schedule = schedulesByType.get(key);
  if (!schedule) {
    // Fuzzy match: look for a schedule whose key overlaps with the sailing key
    for (const [schedKey, schedStops] of schedulesByType) {
      if (key.includes(schedKey) || schedKey.includes(key)) {
        schedule = schedStops;
        break;
      }
    }
  }
  if (schedule && schedule.length > 0) {
    // Build port calls from the scraped schedule (with real times), then
    // check KNOWN_PORTS for any missing stops (e.g. Celebration Key wasn't
    // in old inaugural schedules). Missing stops get dates only, no times.
    const calls = buildPortCallsFromSchedule(
      schedule,
      sailing.departureDate,
      sailing.duration
    );

    // If the schedule template didn't match (e.g. duration mismatch),
    // fall through to lower tiers instead of augmenting an empty list.
    if (calls.length === 0) {
      logger.debug("Schedule template returned empty — falling through to lower tiers");
    } else {

    // Augment with KNOWN_PORTS entries that aren't in the scraped schedule.
    // Only add if there's room in the itinerary: the number of intermediate
    // port calls (excluding departure/arrival rows) must not exceed
    // (duration − 2) for round-trip or (duration − 1) for one-way, because
    // some days are sea days and the template already knows the correct count.
    const intermediateCalls = calls.filter(
      (c) => !c.port.toLowerCase().includes(sailing.departurePort.toLowerCase().split(",")[0])
    );
    const maxIntermediatePorts = isOneWay
      ? sailing.duration - 1
      : sailing.duration - 2;

    if (intermediateCalls.length < maxIntermediatePorts && calls.length >= 2) {
      const scrapedPortNames = calls.map((c) => c.port.toLowerCase());
      let knownAugment = knownPortsDb[key];
      if (!knownAugment) {
        for (const [dbKey, dbPorts] of Object.entries(knownPortsDb)) {
          if (key.includes(dbKey) || dbKey.includes(key)) {
            knownAugment = dbPorts;
            break;
          }
        }
      }
      if (knownAugment) {
        const returnDate = new Date(sailing.departureDate);
        returnDate.setDate(returnDate.getDate() + sailing.duration);
        const returnDateStr = returnDate.toISOString().split("T")[0];
        let augmented = 0;
        const maxToAdd = maxIntermediatePorts - intermediateCalls.length;

        for (const knownPort of knownAugment) {
          if (augmented >= maxToAdd) break;
          const knownCity = knownPort.toLowerCase().split(",")[0].trim();
          const alreadyPresent = scrapedPortNames.some((p) => {
            const pCity = p.split(",")[0].trim();
            if (pCity === knownCity) return true;
            if (pCity.length < 4 || knownCity.length < 4) return false;
            return pCity.includes(knownCity) || knownCity.includes(pCity);
          });
          if (!alreadyPresent) {
            // Insert before the last port (return to home port) with estimated date
            const insertIdx = Math.max(0, calls.length - 1);
            const prevCall = calls[insertIdx - 1];
            const estDate = prevCall?.date
              ? new Date(prevCall.date + "T00:00:00")
              : new Date(sailing.departureDate + "T00:00:00");
            estDate.setDate(estDate.getDate() + 1);
            const estDateStr = estDate.toISOString().split("T")[0];

            // Don't add if the estimated date would be on or after the return date
            if (estDateStr >= returnDateStr) continue;

            // Try to find arrival/departure times for this port from any other
            // scraped schedule template (e.g. Celebration Key may appear in
            // the Eastern Caribbean template with 08:00-17:00 times).
            let augArrival: string | undefined;
            let augDeparture: string | undefined;
            for (const [, otherSchedule] of schedulesByType) {
              for (const stop of otherSchedule) {
                if (stop.isDeparting || stop.isArriving) continue;
                const stopCity = stop.port.toLowerCase().split(",")[0].trim();
                const cityMatch = stopCity === knownCity ||
                  (stopCity.length >= 4 && knownCity.length >= 4 &&
                   (stopCity.includes(knownCity) || knownCity.includes(stopCity)));
                if (cityMatch) {
                  augArrival = stop.arrival;
                  augDeparture = stop.departure;
                  break;
                }
              }
              if (augArrival) break;
            }

            calls.splice(insertIdx, 0, {
              day: prevCall ? prevCall.day + 1 : 2,
              date: estDateStr,
              port: knownPort,
              arrival: augArrival,
              departure: augDeparture,
            });
            // Update scrapedPortNames to avoid double-adding
            scrapedPortNames.push(knownPort.toLowerCase());
            augmented++;
          }
        }
      }
    }

    return calls;
  } // end else (calls.length > 0)
  } // end if (schedule)

  // ── Tier 2: scraped descriptive port map — exact then partial ──
  // If found, also merge in any KNOWN_PORTS entries for the same key so we
  // don't lose ports that CruiseMapper's descriptive text omits (e.g.
  // Celebration Key is often absent from the Western Caribbean description).
  let ports = portMap.get(key);
  if (!ports) {
    for (const [mapKey, mapPorts] of portMap) {
      if (key.includes(mapKey) || mapKey.includes(key)) {
        ports = mapPorts;
        break;
      }
    }
  }
  if (ports && ports.length > 0) {
    const merged = mergeWithKnownPorts(key, ports, knownPortsDb);
    return buildPortCallsFromList(
      sailing.departurePort,
      merged,
      sailing.duration,
      sailing.departureDate,
      isOneWay,
      schedulesByType
    );
  }

  // ── Tier 3: scraped port lists from schedule blocks (no time template) ──
  let scrapedPorts = portsByType.get(key);
  if (!scrapedPorts) {
    for (const [pKey, pList] of portsByType) {
      if (key.includes(pKey) || pKey.includes(key)) {
        scrapedPorts = pList;
        break;
      }
    }
  }
  if (scrapedPorts && scrapedPorts.length > 0) {
    const merged = mergeWithKnownPorts(key, scrapedPorts, knownPortsDb);
    return buildPortCallsFromList(
      sailing.departurePort,
      merged,
      sailing.duration,
      sailing.departureDate,
      isOneWay,
      schedulesByType
    );
  }

  // ── Tier 4: known ports database — exact then partial ──
  let knownPorts = knownPortsDb[key];
  if (!knownPorts) {
    for (const [dbKey, dbPorts] of Object.entries(knownPortsDb)) {
      if (key.includes(dbKey) || dbKey.includes(key)) {
        knownPorts = dbPorts;
        break;
      }
    }
  }
  if (knownPorts && knownPorts.length > 0) {
    return buildPortCallsFromList(
      sailing.departurePort,
      knownPorts,
      sailing.duration,
      sailing.departureDate,
      isOneWay,
      schedulesByType
    );
  }

  return [];
}

/**
 * Build PortCall[] from the scraped detailed day-by-day schedule.
 * The scraped schedule is from the *current* sailing on the page, so its
 * literal dates belong to that specific voyage. We compute day-offsets from
 * the first entry and then re-anchor to the target sailing's departure date.
 * Times (arrival/departure) are reused as-is since they repeat each voyage.
 */
function buildPortCallsFromSchedule(
  schedule: ScrapedPortStop[],
  sailingDeparture: Date,
  duration: number
): PortCall[] {
  if (schedule.length === 0) return [];

  // Convert "DD Mon" → day-of-year-ish value for offset calculation
  function parseDatePart(dp: string): { month: number; day: number } {
    const [dayStr, monStr] = dp.split(/\s+/);
    return { month: MONTHS[monStr] ?? 0, day: parseInt(dayStr, 10) };
  }

  // Compute a reference date for the first scraped entry so we can derive
  // day offsets for all subsequent entries.
  const first = parseDatePart(schedule[0].datePart);
  // Use the sailing's departure year to compute offsets between scraped dates
  const refYear = sailingDeparture.getFullYear();
  const refDate = new Date(refYear, first.month, first.day);

  // Compute the template's total duration (first entry to last entry)
  const last = parseDatePart(schedule[schedule.length - 1].datePart);
  let lastRef = new Date(refYear, last.month, last.day);
  if (lastRef.getTime() < refDate.getTime()) {
    lastRef = new Date(refYear + 1, last.month, last.day);
  }
  const templateDuration = Math.round(
    (lastRef.getTime() - refDate.getTime()) / 86400000
  );

  // If the template's span doesn't match the sailing's duration, the
  // schedule belongs to a different-length itinerary variant (e.g. a 4-day
  // Bahamas template being applied to a 3-day Bahamas sailing). Return
  // empty to fall through to lower tiers that estimate dates correctly.
  if (templateDuration !== duration) {
    logger.debug(
      { templateDuration, sailingDuration: duration },
      "Schedule template duration mismatch — skipping template"
    );
    return [];
  }

  const fmtDate = (d: Date) => d.toISOString().split("T")[0];
  const calls: PortCall[] = [];

  for (const stop of schedule) {
    const parsed = parseDatePart(stop.datePart);
    let stopRef = new Date(refYear, parsed.month, parsed.day);
    // Handle year rollover (e.g. Dec → Jan)
    if (stopRef.getTime() < refDate.getTime()) {
      stopRef = new Date(refYear + 1, parsed.month, parsed.day);
    }

    // Day offset from the first scraped entry
    const dayOffset = Math.round(
      (stopRef.getTime() - refDate.getTime()) / 86400000
    );

    // Apply offset to the actual sailing departure
    const actualDate = new Date(sailingDeparture);
    actualDate.setDate(actualDate.getDate() + dayOffset);

    calls.push({
      day: dayOffset + 1, // day 1 = departure day
      date: fmtDate(actualDate),
      port: stop.port,
      arrival: stop.arrival,
      departure: stop.departure,
    });
  }

  return calls;
}

/**
 * Build PortCall[] from a port name list (fallback tiers 2-4).
 * Computes estimated dates from the sailing departure date and duration.
 * When schedulesByType is provided, attempts to look up arrival/departure
 * times for each port from any available schedule template on the page.
 */
function buildPortCallsFromList(
  departurePort: string,
  intermediatePorts: string[],
  duration: number,
  departureDate: Date,
  isOneWay: boolean = false,
  schedulesByType?: Map<string, ScrapedPortStop[]>
): PortCall[] {
  const calls: PortCall[] = [];
  const fmtDate = (d: Date) => d.toISOString().split("T")[0];

  // Look up arrival/departure times for a port from any schedule template
  function lookupTimes(portName: string): { arrival?: string; departure?: string } {
    if (!schedulesByType) return {};
    const portCity = portName.toLowerCase().split(",")[0].trim();
    for (const [, sched] of schedulesByType) {
      for (const stop of sched) {
        if (stop.isDeparting || stop.isArriving) continue;
        const stopCity = stop.port.toLowerCase().split(",")[0].trim();
        if (stopCity === portCity) return { arrival: stop.arrival, departure: stop.departure };
        if (stopCity.length >= 4 && portCity.length >= 4 &&
            (stopCity.includes(portCity) || portCity.includes(stopCity))) {
          return { arrival: stop.arrival, departure: stop.departure };
        }
      }
    }
    return {};
  }

  // Day 1: departure from home port — look up departure time from schedule
  const depTimes = lookupTimes(departurePort);
  // For departure port, only use the departure time (from "Departing" rows)
  let homeDepartureTime: string | undefined;
  if (schedulesByType) {
    for (const [, sched] of schedulesByType) {
      for (const stop of sched) {
        if (stop.isDeparting) {
          homeDepartureTime = stop.departure;
          break;
        }
      }
      if (homeDepartureTime) break;
    }
  }

  calls.push({
    day: 1,
    date: fmtDate(departureDate),
    port: departurePort,
    departure: homeDepartureTime,
  });

  // Filter out intermediate ports that match the departure port (for one-way
  // sailings, KNOWN_PORTS may include the departure city as an intermediate)
  const depCity = departurePort.toLowerCase().split(",")[0].trim();
  const filteredPorts = intermediatePorts.filter((p) => {
    const pCity = p.toLowerCase().split(",")[0].trim();
    return !pCity.includes(depCity) && !depCity.includes(pCity);
  });

  // Limit intermediate ports to what fits in the sailing.
  // Round-trip: day 1 = departure, last day = return → duration-2 port days.
  // One-way: day 1 = departure, no return → duration-1 port days.
  const maxPorts = Math.max(0, isOneWay ? duration - 1 : duration - 2);
  const portsToUse = filteredPorts.slice(0, maxPorts);

  const portDays = portsToUse.length;
  const availableDays = duration - 1;

  if (isOneWay) {
    // For one-way sailings, detect whether the departure port is in the
    // US/Caribbean (eastbound → ports near end) or Europe (westbound → ports
    // near start). The KNOWN_PORTS for transatlantic lists European ports,
    // so they should be near the coast being approached/departed.
    const depLower = departurePort.toLowerCase();
    const departingFromUS = [...US_HOME_PORTS].some((p) => depLower.includes(p));

    if (departingFromUS) {
      // Eastbound (US → Europe): ports are near the end of the voyage
      const startDay = Math.max(2, duration - portDays + 1);
      for (let i = 0; i < portsToUse.length; i++) {
        const dayNum = Math.min(startDay + i, duration);
        const portDate = new Date(departureDate);
        portDate.setDate(portDate.getDate() + dayNum - 1);
        const times = lookupTimes(portsToUse[i]);
        calls.push({
          day: dayNum,
          date: fmtDate(portDate),
          port: portsToUse[i],
          arrival: times.arrival,
          departure: times.departure,
        });
      }
    } else {
      // Westbound (Europe → US): ports are near the start of the voyage
      // (the ship departs Europe, visits nearby ports, then crosses the Atlantic).
      // Reverse the port order since KNOWN_PORTS is in eastbound order
      // (Azores→Madeira→Spain) but westbound visits them in reverse
      // (nearby Spanish ports first, then Atlantic islands).
      const westPorts = [...portsToUse].reverse();
      for (let i = 0; i < westPorts.length; i++) {
        const dayNum = i + 2; // start from day 2
        const portDate = new Date(departureDate);
        portDate.setDate(portDate.getDate() + dayNum - 1);
        const times = lookupTimes(westPorts[i]);
        calls.push({
          day: dayNum,
          date: fmtDate(portDate),
          port: westPorts[i],
          arrival: times.arrival,
          departure: times.departure,
        });
      }
    }
  } else {
    // Round-trip: place ports before the return, leaving sea days after
    // departure.  Most Caribbean/Bahamas sailings depart, cross open water
    // for 1-2 days, then visit ports on consecutive days before heading home.
    // For short sailings (≤5d) this means "sea first, then ports".  For
    // longer ones we centre the ports so there's a sea day cushion on both
    // ends of the voyage.
    const seaDays = availableDays - portDays;
    const startDay =
      duration <= 5
        ? Math.max(2, availableDays - portDays + 2) // ports at the end
        : Math.max(2, Math.ceil(seaDays / 2) + 1);  // centre ports

    for (let i = 0; i < portsToUse.length; i++) {
      const dayNum = Math.min(startDay + i, duration);
      const portDate = new Date(departureDate);
      portDate.setDate(portDate.getDate() + dayNum - 1);
      const times = lookupTimes(portsToUse[i]);
      calls.push({
        day: dayNum,
        date: fmtDate(portDate),
        port: portsToUse[i],
        arrival: times.arrival,
        departure: times.departure,
      });
    }

    // Last day: return to departure port — look up arrival time
    const returnDate = new Date(departureDate);
    returnDate.setDate(returnDate.getDate() + duration);
    let homeArrivalTime: string | undefined;
    if (schedulesByType) {
      for (const [, sched] of schedulesByType) {
        for (const stop of sched) {
          if (stop.isArriving) {
            homeArrivalTime = stop.arrival;
            break;
          }
        }
        if (homeArrivalTime) break;
      }
    }
    calls.push({
      day: duration + 1,
      date: fmtDate(returnDate),
      port: departurePort,
      arrival: homeArrivalTime,
    });
  }

  return calls;
}

// ---------------------------------------------------------------------------
// Ship page scraping (sailings + ports)
// ---------------------------------------------------------------------------

/**
 * Scrape a single ship's page for sailings within the date window,
 * including port-of-call data.
 */
export async function scrapeShipSailings(
  ship: Ship,
  windowStart: Date,
  windowEnd: Date,
  knownPortsDb: Record<string, string[]>
): Promise<Sailing[]> {
  const html = await fetchPage(ship.url);
  const $ = cheerio.load(html);
  const bodyText = $("body").text();

  // ── Extract port information ──
  const { schedulesByType, portsByType } =
    parseAllItinerarySchedules($, bodyText);
  const portMap = parseDescriptivePortMappings(bodyText);

  // Merge scraped port lists into the descriptive port map for richer fallback
  for (const [typeKey, scrapedPorts] of portsByType) {
    if (!portMap.has(typeKey)) {
      portMap.set(typeKey, scrapedPorts);
    }
  }

  logger.debug(
    {
      ship: ship.name,
      scheduleTypes: [...schedulesByType.keys()],
      portMapEntries: portMap.size,
    },
    "Extracted port data"
  );

  // ── Extract sailings ──
  const sailings: Sailing[] = [];

  // Strategy 1: Look for table rows in the itinerary/schedule section.
  // Collect sailing metadata AND the data-row ID for per-sailing AJAX lookups.
  interface SailingCandidate {
    departureDate: Date;
    duration: number;
    itineraryName: string;
    departurePort: string;
    priceFrom?: number;
    sailingUrl: string;
    dataRowId?: string;
  }

  const candidates: SailingCandidate[] = [];
  const rows = $("table").find("tr").toArray();

  for (const row of rows) {
    const cells = $(row).find("td").toArray();
    if (cells.length < 3) continue;

    const cellTexts = cells.map((c) => $(c).text().trim());

    // Try to find a date in the first cell (format: "2026 Feb 14")
    const dateText = cellTexts[0];
    const departureDate = parseCruiseMapperDate(dateText);
    if (!departureDate) continue;

    // Check if this sailing is within our window
    if (departureDate < windowStart || departureDate > windowEnd) continue;

    // Parse itinerary info from second cell
    const { duration, itineraryName } = parseItineraryText(cellTexts[1]);
    if (duration < 1) continue;

    // Departure port from third cell
    const departurePort = cellTexts[2]?.trim();
    if (!departurePort) continue;

    // Price from fourth cell (if present)
    let priceFrom: number | undefined;
    if (cellTexts.length >= 4) {
      const priceMatch = cellTexts[3].match(/\$?([\d,]+)/);
      if (priceMatch) {
        const parsed = parseInt(priceMatch[1].replace(/,/g, ""), 10);
        if (!isNaN(parsed)) priceFrom = parsed;
      }
    }

    // Look for a detail link in the row
    const detailLink = $(row).find("a[href]").first().attr("href") ?? "";
    const sailingUrl = detailLink.startsWith("http")
      ? detailLink
      : detailLink
        ? `${BASE_URL}${detailLink}`
        : ship.url;

    // Extract data-row ID for AJAX per-sailing schedule lookup
    const dataRowId = $(row).attr("data-row");

    candidates.push({
      departureDate,
      duration,
      itineraryName,
      departurePort,
      priceFrom,
      sailingUrl,
      dataRowId,
    });
  }

  // ── Deduplicate candidates by departure date ──────────────────────────
  // CruiseMapper pages can list the same sailing in multiple table sections.
  // Keep the first occurrence (which is typically the most specific).
  const seenDates = new Set<string>();
  const uniqueCandidates = candidates.filter((c) => {
    const key = c.departureDate.toISOString().split("T")[0];
    if (seenDates.has(key)) return false;
    seenDates.add(key);
    return true;
  });

  if (uniqueCandidates.length < candidates.length) {
    logger.debug(
      { duplicates: candidates.length - uniqueCandidates.length },
      "Removed duplicate sailing candidates"
    );
  }

  // ── Fetch per-sailing schedules via AJAX (Tier 0) ──────────────────────
  // For each sailing with a data-row ID, fetch the exact port schedule from
  // CruiseMapper's AJAX endpoint.  This gives us the real ports, dates, and
  // times for each individual sailing — no guessing required.
  for (const cand of uniqueCandidates) {
    let ports: PortCall[] = [];

    if (cand.dataRowId) {
      await sleep(AJAX_DELAY_MS);
      const schedHtml = await fetchSailingSchedule(cand.dataRowId, ship.url);
      if (schedHtml) {
        const ajaxPorts = parseSailingScheduleHtml(schedHtml, cand.departureDate);
        if (ajaxPorts.length > 0) {
          ports = fillSeaDays(ajaxPorts);
          logger.debug(
            { dataRow: cand.dataRowId, ports: ajaxPorts.length },
            "Used AJAX per-sailing schedule"
          );
        }
      }
    }

    // Fall back to template/known ports system if AJAX didn't yield ports
    if (ports.length === 0) {
      ports = buildPortCalls(
        {
          itineraryName: cand.itineraryName,
          departurePort: cand.departurePort,
          duration: cand.duration,
          departureDate: cand.departureDate,
        },
        schedulesByType,
        portsByType,
        portMap,
        knownPortsDb
      );
    }

    const returnDate = new Date(cand.departureDate);
    returnDate.setDate(returnDate.getDate() + cand.duration);

    sailings.push({
      shipName: ship.name,
      departureDate: cand.departureDate.toISOString().split("T")[0],
      departureTime: ports[0]?.departure,
      returnDate: returnDate.toISOString().split("T")[0],
      returnTime: ports.length > 0 ? ports[ports.length - 1]?.arrival : undefined,
      duration: cand.duration,
      itineraryName: cand.itineraryName || "Unknown",
      departurePort: cand.departurePort || "Unknown",
      ports,
      priceFrom: cand.priceFrom,
      currency: cand.priceFrom ? "USD" : undefined,
      url: cand.sailingUrl,
    });
  }

  // Strategy 2: If no table rows found, try parsing text-based listings
  if (sailings.length === 0) {
    $("[class*='itinerary'], [class*='schedule'], [class*='sailing']")
      .find("[class*='row'], li, dl")
      .each((_i, el) => {
        const text = $(el).text().trim();
        const match = text.match(
          /(\d{4}\s+\w{3}\s+\d{1,2})\s*[|\-]\s*(\d+\s*days?[^|$]*)[|\-]\s*([^|$]+?)(?:[|\-]\s*\$?([\d,]+))?$/i
        );
        if (!match) return;

        const departureDate = parseCruiseMapperDate(match[1]);
        if (!departureDate) return;
        if (departureDate < windowStart || departureDate > windowEnd) return;

        const { duration, itineraryName } = parseItineraryText(match[2]);
        if (duration < 1) return;
        const departurePort = match[3].trim();
        if (!departurePort) return;
        const priceFromRaw = match[4]
          ? parseInt(match[4].replace(/,/g, ""), 10)
          : NaN;
        const priceFrom = isNaN(priceFromRaw) ? undefined : priceFromRaw;

        const returnDate = new Date(departureDate);
        returnDate.setDate(returnDate.getDate() + duration);

        const ports = buildPortCalls(
          { itineraryName, departurePort, duration, departureDate },
          schedulesByType,
          portsByType,
          portMap,
          knownPortsDb
        );

        sailings.push({
          shipName: ship.name,
          departureDate: departureDate.toISOString().split("T")[0],
          departureTime: ports[0]?.departure,
          returnDate: returnDate.toISOString().split("T")[0],
          returnTime: ports.length > 0 ? ports[ports.length - 1]?.arrival : undefined,
          duration,
          itineraryName: itineraryName || "Unknown",
          departurePort: departurePort || "Unknown",
          ports,
          priceFrom,
          currency: priceFrom ? "USD" : undefined,
          url: ship.url,
        });
      });
  }

  // Strategy 3: Brute-force text extraction from the whole page body
  if (sailings.length === 0) {
    const lineRegex =
      /(\d{4}\s+[A-Z][a-z]{2}\s+\d{1,2})\s+(\d+\s+days?[^$\n]*?)\s{2,}([A-Z][a-z]+(?:\s[A-Z][a-z]+)*)\s+\$?([\d,]+)/gi;
    let lineMatch: RegExpExecArray | null;
    while ((lineMatch = lineRegex.exec(bodyText)) !== null) {
      const departureDate = parseCruiseMapperDate(lineMatch[1]);
      if (!departureDate) continue;
      if (departureDate < windowStart || departureDate > windowEnd) continue;

      const { duration, itineraryName } = parseItineraryText(lineMatch[2]);
      if (duration < 1) continue;
      const departurePort = lineMatch[3].trim();
      if (!departurePort) continue;
      const priceFromRaw = parseInt(lineMatch[4].replace(/,/g, ""), 10);
      const priceFrom = isNaN(priceFromRaw) ? undefined : priceFromRaw;

      const returnDate = new Date(departureDate);
      returnDate.setDate(returnDate.getDate() + duration);

      const ports = buildPortCalls(
        { itineraryName, departurePort, duration, departureDate },
        schedulesByType,
        portsByType,
        portMap,
        knownPortsDb
      );


      sailings.push({
        shipName: ship.name,
        departureDate: departureDate.toISOString().split("T")[0],
        departureTime: ports[0]?.departure,
        returnDate: returnDate.toISOString().split("T")[0],
        returnTime: ports.length > 0 ? ports[ports.length - 1]?.arrival : undefined,
        duration,
        itineraryName: itineraryName || "Unknown",
        departurePort: departurePort || "Unknown",
        ports,
        priceFrom,
        currency: priceFrom ? "USD" : undefined,
        url: ship.url,
      });
    }
  }

  // Filter out sailings with no ports (indicates a parsing failure — the
  // sailing shell is valid but we couldn't resolve any port calls).
  const validSailings = sailings.filter((s) => s.ports.length > 0);
  if (validSailings.length < sailings.length) {
    logger.debug(
      { dropped: sailings.length - validSailings.length },
      "Dropped sailings with 0 ports"
    );
  }

  logger.info(
    { ship: ship.name, sailingsFound: validSailings.length },
    "Scraped ship sailings"
  );
  return validSailings;
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

/**
 * Main scrape orchestrator. Scrapes all active ships for a cruise line
 * and their sailings within the next `days` days, including ports of call.
 *
 * @param shipFilter  If set, only scrape the ship whose name matches
 *                    (case-insensitive). Skips all other ships.
 */
export async function scrapeAll(
  config: CruiseLineConfig,
  days: number = 60,
  shipFilter?: string
): Promise<ScrapeResult> {
  if (config.id === "ncl") {
    return scrapeNclOfficialSite(config, days, shipFilter);
  }
  if (config.id === "carnival") {
    return scrapeCarnivalOfficialSite(config, days, shipFilter);
  }
  if (config.id === "lindblad") {
    return scrapeLindbladOfficialSite(config, days, shipFilter);
  }

  const now = new Date();
  const windowStart = new Date(now);
  windowStart.setHours(0, 0, 0, 0);

  const windowEnd = new Date(windowStart);
  windowEnd.setDate(windowEnd.getDate() + days);

  logger.info(
    {
      cruiseLine: config.displayName,
      windowStart: windowStart.toISOString().split("T")[0],
      windowEnd: windowEnd.toISOString().split("T")[0],
    },
    `Starting ${config.displayName} scrape`
  );

  // Step 1: Get all ships and filter to active only
  const allShips = await scrapeShipList(config);
  let activeShips = allShips.filter((s) => s.active);
  logger.info(
    {
      total: allShips.length,
      active: activeShips.length,
      skipped: allShips.filter((s) => !s.active).map((s) => s.name),
    },
    "Filtered to active ships"
  );

  // Apply ship name filter if specified (only scrape one ship)
  if (shipFilter) {
    const filterLower = shipFilter.toLowerCase();
    const matched = activeShips.filter(
      (s) => s.name.toLowerCase() === filterLower
    );
    if (matched.length === 0) {
      logger.warn(
        { shipFilter, availableShips: activeShips.map((s) => s.name) },
        `No active ship matches --ship "${shipFilter}"`
      );
      console.warn(
        `⚠ No active ship matches "${shipFilter}". Available ships:\n` +
          activeShips.map((s) => `  • ${s.name}`).join("\n")
      );
    } else {
      console.log(`Ship filter: scraping only "${matched[0].name}"`);
    }
    activeShips = matched;
  }

  await sleep(DELAY_MS);

  // Step 2: Scrape each active ship's sailings (with polite delay)
  const allSailings: Sailing[] = [];

  for (const ship of activeShips) {
    try {
      const sailings = await scrapeShipSailings(
        ship, windowStart, windowEnd, config.knownPorts
      );
      allSailings.push(...sailings);
    } catch (err) {
      logger.error({ ship: ship.name, err }, "Failed to scrape ship");
    }
    await sleep(DELAY_MS);
  }

  // Step 3: Apply itinerary name override if configured (e.g. "Cruise" for NCL)
  if (config.itineraryNameOverride) {
    for (const s of allSailings) {
      s.itineraryName = config.itineraryNameOverride;
    }
  }

  // Step 4: Sort by departure date, then ship name
  allSailings.sort((a, b) => {
    const dateCompare = a.departureDate.localeCompare(b.departureDate);
    return dateCompare !== 0
      ? dateCompare
      : a.shipName.localeCompare(b.shipName);
  });

  const uniqueShips = [...new Set(allSailings.map((s) => s.shipName))].sort();

  const result: ScrapeResult = {
    cruiseLine: config.displayName,
    scrapedAt: now.toISOString(),
    windowStart: windowStart.toISOString().split("T")[0],
    windowEnd: windowEnd.toISOString().split("T")[0],
    totalSailings: allSailings.length,
    ships: uniqueShips,
    sailings: allSailings,
  };

  logger.info(
    {
      totalSailings: allSailings.length,
      shipsWithSailings: uniqueShips.length,
    },
    "Scrape complete"
  );

  return result;
}
