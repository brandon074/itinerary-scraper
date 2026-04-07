/**
 * Norwegian Cruise Line — live scrape from the current vacations/vacation-builder stack.
 *
 * Sources:
 * - /api/v2/vacations/search                      (default vacations catalog; subset of products)
 * - /api/browse/v2/itineraries?pageSize=5000    (full itinerary-code index; merged so we do not miss codes)
 * - /vacation-builder/api/itinerary/{code}      (itinerary metadata)
 * - /vacation-builder/api/v2/itinerary/{code}/sailings?numberOfGuests=2
 * - /vacation-builder/api/itinerary/{code}/package/{packageId}/events
 *
 * Throttling / WAF (403 under load): tune with env:
 *   NCL_SCRAPE_CONCURRENCY     parallel itinerary workers (default 3; was 6)
 *   NCL_SCRAPE_BATCH_DELAY_MS  pause after each batch (default 600)
 *   NCL_HTTP_MAX_RETRIES       extra attempts on 403/429/502/503 (default 2 → 3 tries)
 *   NCL_HTTP_RETRY_BASE_MS     base backoff before retry (default 1200; exponential + jitter)
 */

import { request } from "undici";
import pino from "pino";
import type { CruiseLineConfig, PortCall, Sailing, ScrapeResult } from "./types";

const logger = pino({ level: process.env.LOG_LEVEL ?? "info" });

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const NCL_ORIGIN = "https://www.ncl.com";
const VACATIONS_SEARCH = `${NCL_ORIGIN}/api/v2/vacations/search`;
const BROWSE_ITINERARIES = `${NCL_ORIGIN}/api/browse/v2/itineraries?pageSize=5000`;
const VB_API = `${NCL_ORIGIN}/vacation-builder/api`;
const SEARCH_PAGE_SIZE = 200;

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const v = parseInt(raw, 10);
  if (Number.isNaN(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

/** Parallel vacation-builder fetches — lower reduces 403 from edge rate limits. */
const NCL_SCRAPE_CONCURRENCY = envInt("NCL_SCRAPE_CONCURRENCY", 3, 1, 16);
const NCL_SCRAPE_BATCH_DELAY_MS = envInt("NCL_SCRAPE_BATCH_DELAY_MS", 600, 0, 120_000);
const NCL_HTTP_MAX_RETRIES = envInt("NCL_HTTP_MAX_RETRIES", 2, 0, 8);
const NCL_HTTP_RETRY_BASE_MS = envInt("NCL_HTTP_RETRY_BASE_MS", 1200, 200, 60_000);

/** Logged at end of scrape — high 403/429 or changing totals across runs ⇒ WAF / throttling / IP reputation. */
export type NclEndpointKind =
  | "vacations_search"
  | "browse_itineraries"
  | "vb_itinerary"
  | "vb_sailings"
  | "vb_package_events";

export interface NclScrapeDiagnostics {
  http: {
    requestCount: number;
    statusHistogram: Record<string, number>;
    non200ByEndpoint: Partial<Record<NclEndpointKind, number>>;
  };
  catalog: {
    vacationsRows: number;
    vacationsUniqueCodes: number;
    browseUniqueCodes: number;
    mergedUniqueCodes: number;
    vacationsSearchFailed: boolean;
    browseFailed: boolean;
  };
  processing: {
    codesNoItinerary: number;
    codesNoShipName: number;
    vbSailingsFetchFailed: number;
    codesZeroSailingResults: number;
    sailingPackagesOutsideWindow: number;
    sailingPackagesNoDates: number;
    packageEventsFetchFailed: number;
    sailingsSkippedDuplicateFingerprint: number;
  };
}

function emptyDiagnostics(): NclScrapeDiagnostics {
  return {
    http: {
      requestCount: 0,
      statusHistogram: {},
      non200ByEndpoint: {},
    },
    catalog: {
      vacationsRows: 0,
      vacationsUniqueCodes: 0,
      browseUniqueCodes: 0,
      mergedUniqueCodes: 0,
      vacationsSearchFailed: false,
      browseFailed: false,
    },
    processing: {
      codesNoItinerary: 0,
      codesNoShipName: 0,
      vbSailingsFetchFailed: 0,
      codesZeroSailingResults: 0,
      sailingPackagesOutsideWindow: 0,
      sailingPackagesNoDates: 0,
      packageEventsFetchFailed: 0,
      sailingsSkippedDuplicateFingerprint: 0,
    },
  };
}

function logUrlSnippet(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search ? u.search.slice(0, 80) : ""}`;
  } catch {
    return url.slice(0, 100);
  }
}

interface VacationsSearchResponse {
  itineraries?: VacationsSearchItinerary[];
  total?: number;
}

interface VacationsSearchItinerary {
  code: string;
  title?: string;
  startingLocation?: string;
  ship?: { code?: string; title?: string };
  duration?: { days?: number };
}

/** Browse index row — only `codes` is required for merging the full code list. */
interface BrowseItineraryRow {
  codes: string[];
}

interface VbItinerary {
  code: string;
  title?: string | { full?: string; short?: string };
  startingLocation?: string;
  ship?: { code?: string; title?: string };
  duration?: number | { days?: number };
  portsOfCall?: Array<{ code?: string; title?: string }>;
}

interface VbItinerarySailingsResponse {
  results?: Array<{
    sailing?: {
      packageId?: string;
      vacationStartDate?: string;
      vacationEndDate?: string;
      sailStartDate?: string;
      sailEndDate?: string;
    };
  }>;
}

/** Package /events payload — times often live in `portInfo.dailySchedule`, not `title`. */
interface VbPackageEvent {
  eventType?: string;
  date?: string;
  order?: number;
  title?: string;
  portInfo?: {
    dailySchedule?: string;
    isEmbarkation?: boolean;
    isDisembarkation?: boolean;
    isTender?: boolean;
    code?: string;
  };
}

interface VbPackageEventDay {
  day?: number;
  events?: VbPackageEvent[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Same-origin JSON calls from ncl.com often 403 without a browser-like Referer/Origin.
 * Datacenter / cloud IPs may still get Akamai "Access Denied" — use a residential VPN/proxy if needed.
 */
function nclJsonHeaders(refererPath: string): Record<string, string> {
  return {
    "User-Agent": USER_AGENT,
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: `${NCL_ORIGIN}${refererPath.startsWith("/") ? refererPath : `/${refererPath}`}`,
    Origin: NCL_ORIGIN,
    "Sec-Fetch-Dest": "empty",
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Site": "same-origin",
  };
}

function isRetryableNclStatus(code: number): boolean {
  return code === 403 || code === 429 || code === 502 || code === 503;
}

async function fetchNclJson<T>(
  url: string,
  refererPath: string,
  kind: NclEndpointKind,
  diag: NclScrapeDiagnostics
): Promise<T> {
  const maxAttempts = NCL_HTTP_MAX_RETRIES + 1;
  let lastStatus = 0;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    diag.http.requestCount++;
    const res = await request(url, {
      headers: nclJsonHeaders(refererPath),
    });
    lastStatus = res.statusCode;
    const sk = String(res.statusCode);
    diag.http.statusHistogram[sk] = (diag.http.statusHistogram[sk] ?? 0) + 1;

    if (res.statusCode === 200) {
      return (await res.body.json()) as T;
    }

    // Drain body so the connection can be reused.
    await res.body.text();

    const willRetry =
      attempt < maxAttempts - 1 && isRetryableNclStatus(res.statusCode);

    if (res.statusCode === 403 || res.statusCode === 429) {
      logger.warn(
        {
          kind,
          status: res.statusCode,
          path: logUrlSnippet(url),
          attempt: attempt + 1,
          maxAttempts,
          willRetry,
        },
        "NCL HTTP 403/429 — WAF or rate limit; retrying with backoff if configured"
      );
    }

    if (!willRetry) {
      diag.http.non200ByEndpoint[kind] =
        (diag.http.non200ByEndpoint[kind] ?? 0) + 1;
      const hint =
        res.statusCode === 403
          ? " (403 often = IP blocked by WAF; lower NCL_SCRAPE_CONCURRENCY, increase delays, or use residential network/proxy)"
          : "";
      throw new Error(`HTTP ${res.statusCode} fetching ${url}${hint}`);
    }

    const backoff =
      NCL_HTTP_RETRY_BASE_MS * Math.pow(2, attempt) +
      Math.floor(Math.random() * 400);
    logger.debug(
      { kind, attempt: attempt + 1, backoffMs: backoff },
      "NCL HTTP retry backoff"
    );
    await sleep(backoff);
  }

  diag.http.non200ByEndpoint[kind] =
    (diag.http.non200ByEndpoint[kind] ?? 0) + 1;
  throw new Error(`HTTP ${lastStatus} fetching ${url} (exhausted retries)`);
}

function normalizeShipTitle(name: string, config: CruiseLineConfig): string {
  const lower = name.toLowerCase();
  for (const [from, to] of Object.entries(config.shipNameAliases)) {
    if (from.toLowerCase() === lower) return to;
  }
  return name;
}

function normalizeTitle(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "object") {
    const obj = value as { full?: unknown; short?: unknown };
    if (typeof obj.full === "string" && obj.full.trim()) return obj.full.trim();
    if (typeof obj.short === "string" && obj.short.trim()) return obj.short.trim();
  }
  return "";
}

function normalizeDurationDays(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (
    value &&
    typeof value === "object" &&
    typeof (value as { days?: unknown }).days === "number"
  ) {
    return (value as { days: number }).days;
  }
  return 0;
}

function isSeaLabel(title: string): boolean {
  const lower = title.toLowerCase();
  return (
    lower.includes("at sea") ||
    lower.includes("sea day") ||
    lower.includes("cruising")
  );
}

function ymdFromIso(value: string): string {
  return value.slice(0, 10);
}

function hhmmFromIso(value?: string): string | undefined {
  if (!value || value.length < 16) return undefined;
  const time = value.slice(11, 16);
  return time === "00:00" ? undefined : time;
}

function hhmmFromAmPmParts(h: string, mm: string, apRaw: string): string {
  let hh = parseInt(h, 10);
  const ap = apRaw.toUpperCase();
  if (hh === 12) hh = 0;
  if (ap === "PM") hh += 12;
  return `${String(hh).padStart(2, "0")}:${mm}`;
}

function hhmmFromText(value?: string): string | undefined {
  if (!value) return undefined;
  const m = value.match(/(\d{1,2}):(\d{2})\s*([AaPp][Mm])/);
  if (!m) return undefined;
  return hhmmFromAmPmParts(m[1], m[2], m[3]);
}

/** All clock times in order, e.g. "7:00 AM - 5:00 PM" → ["07:00","17:00"]. */
function allHhmmFromText(value: string): string[] {
  const out: string[] = [];
  const re = /(\d{1,2}):(\d{2})\s*([AaPp][Mm])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value)) !== null) {
    out.push(hhmmFromAmPmParts(m[1], m[2], m[3]));
  }
  return out;
}

function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function parseIsoMs(value?: string): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

async function fetchAllVacationsItineraries(
  diag: NclScrapeDiagnostics
): Promise<VacationsSearchItinerary[]> {
  const out: VacationsSearchItinerary[] = [];
  let offset = 0;
  let total = Number.POSITIVE_INFINITY;
  while (offset < total) {
    const url = `${VACATIONS_SEARCH}?limit=${SEARCH_PAGE_SIZE}&offset=${offset}`;
    const page = await fetchNclJson<VacationsSearchResponse>(
      url,
      "/vacations",
      "vacations_search",
      diag
    );
    const rows = page.itineraries ?? [];
    total = page.total ?? rows.length;
    out.push(...rows);
    if (rows.length === 0) break;
    offset += rows.length;
  }
  return out;
}

/** Full itinerary-code list from legacy browse API (much larger than default vacations search). */
async function fetchBrowseItineraryCodes(diag: NclScrapeDiagnostics): Promise<string[]> {
  const rows = await fetchNclJson<BrowseItineraryRow[]>(
    BROWSE_ITINERARIES,
    "/cruises",
    "browse_itineraries",
    diag
  );
  if (!Array.isArray(rows)) {
    throw new Error("Unexpected browse API response (not an array)");
  }
  return [...new Set(rows.flatMap((r) => r.codes ?? []))];
}

async function fetchVbItinerary(
  code: string,
  diag: NclScrapeDiagnostics
): Promise<VbItinerary | null> {
  try {
    return await fetchNclJson<VbItinerary>(
      `${VB_API}/itinerary/${encodeURIComponent(code)}`,
      "/vacation-builder/planning/cruiseItinerary",
      "vb_itinerary",
      diag
    );
  } catch (err) {
    logger.debug({ code, err }, "Vacation-builder itinerary fetch failed");
    return null;
  }
}

async function fetchVbSailings(
  code: string,
  diag: NclScrapeDiagnostics
): Promise<VbItinerarySailingsResponse | null> {
  try {
    return await fetchNclJson<VbItinerarySailingsResponse>(
      `${VB_API}/v2/itinerary/${encodeURIComponent(code)}/sailings?numberOfGuests=2`,
      "/vacation-builder/planning/cruiseItinerary",
      "vb_sailings",
      diag
    );
  } catch (err) {
    logger.debug({ code, err }, "Vacation-builder sailings fetch failed");
    return null;
  }
}

async function fetchVbPackageEvents(
  code: string,
  packageId: string,
  diag: NclScrapeDiagnostics
): Promise<VbPackageEventDay[] | null> {
  try {
    return await fetchNclJson<VbPackageEventDay[]>(
      `${VB_API}/itinerary/${encodeURIComponent(code)}/package/${
        encodeURIComponent(packageId)
      }/events`,
      "/vacation-builder/planning/cruiseItinerary",
      "vb_package_events",
      diag
    );
  } catch (err) {
    logger.debug({ code, packageId, err }, "Vacation-builder package events fetch failed");
    return null;
  }
}

function buildPortCallsFromEvents(days: VbPackageEventDay[]): PortCall[] {
  const sorted = [...days].sort((a, b) => (a.day ?? 0) - (b.day ?? 0));
  const out: PortCall[] = [];
  for (const d of sorted) {
    const events = [...(d.events ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    if (events.length === 0) continue;
    const primary = events.find((e) =>
      ["PORT", "AT_SEA", "SCENIC"].includes((e.eventType ?? "").toUpperCase())
    ) ?? events[0];
    if (!primary?.title || !primary?.date) continue;

    // Only true for real sea days — not every non-PORT day (land/cruisetour legs use other types).
    const et = (primary.eventType ?? "").toUpperCase();
    const isSeaDay = et === "AT_SEA" || isSeaLabel(primary.title);
    const timed = events
      .map((e) => ({
        time: hhmmFromIso(e.date) ?? hhmmFromText(e.title),
        title: (e.title ?? "").toUpperCase(),
      }))
      .filter((x): x is { time: string; title: string } => Boolean(x.time));
    const timeEvents = timed.map((x) => x.time);
    const embark = timed.find((x) => x.title.includes("EMBARK"))?.time;
    const debark = timed.find((x) =>
      x.title.includes("DEBARK") || x.title.includes("DISEMBARK")
    )?.time;

    // API puts "7:00 AM - 5:00 PM" in portInfo.dailySchedule (see Cozumel); title has no range.
    let rangeArrival: string | undefined;
    let rangeDeparture: string | undefined;
    let scheduleEmbarkOnly: string | undefined;
    let scheduleDebarkOnly: string | undefined;
    for (const e of events) {
      const sched = e.portInfo?.dailySchedule?.trim();
      if (!sched) continue;
      const fromSched = allHhmmFromText(sched);
      if (fromSched.length >= 2) {
        rangeArrival = fromSched[0];
        rangeDeparture = fromSched[fromSched.length - 1];
        break;
      }
      if (fromSched.length === 1) {
        if (e.portInfo?.isEmbarkation) scheduleEmbarkOnly = fromSched[0];
        if (e.portInfo?.isDisembarkation) scheduleDebarkOnly = fromSched[0];
      }
    }
    if (!rangeArrival || !rangeDeparture) {
      for (const e of events) {
        const fromTitle = allHhmmFromText(e.title ?? "");
        if (fromTitle.length >= 2) {
          rangeArrival = fromTitle[0];
          rangeDeparture = fromTitle[fromTitle.length - 1];
          break;
        }
      }
    }

    const call: PortCall = {
      day: d.day ?? (out.length + 1),
      date: ymdFromIso(primary.date),
      port: primary.title.trim(),
      isSeaDay,
    };

    if (rangeArrival && rangeDeparture) {
      call.arrival = rangeArrival;
      call.departure = rangeDeparture;
    } else if (scheduleEmbarkOnly) {
      call.departure = scheduleEmbarkOnly;
    } else if (scheduleDebarkOnly) {
      call.arrival = scheduleDebarkOnly;
    } else if (embark) {
      call.departure = embark;
    } else if (debark) {
      call.arrival = debark;
    } else if (timeEvents.length >= 2) {
      call.arrival = timeEvents[0];
      call.departure = timeEvents[timeEvents.length - 1];
    } else if (timeEvents.length === 1) {
      if (out.length === 0) call.departure = timeEvents[0];
      else call.arrival = timeEvents[0];
    }

    out.push(call);
  }
  if (out.length > 0) {
    const last = out[out.length - 1];
    if (!last.arrival && last.departure && out.length > 1) {
      last.arrival = last.departure;
      delete last.departure;
    }
  }
  return out;
}

function buildPortCallsFallback(
  itinerary: VbItinerary,
  embarkYmd: string
): PortCall[] {
  const ports = itinerary.portsOfCall ?? [];
  if (ports.length > 0) {
    return ports.map((p, i) => ({
      day: i + 1,
      date: addDays(embarkYmd, i),
      port: p.title?.trim() || "At Sea",
      isSeaDay: isSeaLabel(p.title ?? ""),
    }));
  }
  if (!itinerary.startingLocation) return [];
  return [{
    day: 1,
    date: embarkYmd,
    port: itinerary.startingLocation,
    isSeaDay: false,
  }];
}

function exactCruiseFingerprint(s: Sailing): string {
  const ports = (s.ports ?? [])
    .map(
      (p) =>
        `${p.day}|${p.date ?? ""}|${p.port}|${p.arrival ?? ""}|${p.departure ?? ""}|${p.isSeaDay ? "1" : "0"}`
    )
    .join("\n");
  return [
    s.shipName,
    s.departureDate,
    s.returnDate,
    s.departureTime ?? "",
    s.returnTime ?? "",
    s.itineraryName,
    s.departurePort,
    ports,
  ].join("\n---\n");
}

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

  const diag = emptyDiagnostics();

  logger.info(
    {
      days,
      window: [
        windowStart.toISOString().slice(0, 10),
        windowEnd.toISOString().slice(0, 10),
      ],
      concurrency: NCL_SCRAPE_CONCURRENCY,
      batchDelayMs: NCL_SCRAPE_BATCH_DELAY_MS,
      httpMaxRetries: NCL_HTTP_MAX_RETRIES,
      httpRetryBaseMs: NCL_HTTP_RETRY_BASE_MS,
    },
    "NCL vacations/vacation-builder scrape starting (throttle tuning via NCL_* env — see file header)"
  );

  const [searchSettled, browseSettled] = await Promise.allSettled([
    fetchAllVacationsItineraries(diag),
    fetchBrowseItineraryCodes(diag),
  ]);

  let searchRows: VacationsSearchItinerary[] = [];
  if (searchSettled.status === "fulfilled") {
    searchRows = searchSettled.value;
  } else {
    diag.catalog.vacationsSearchFailed = true;
    logger.warn(
      { err: searchSettled.reason },
      "Vacations search failed (e.g. 403); continuing with browse itinerary codes only"
    );
  }

  let browseCodes: string[] = [];
  if (browseSettled.status === "fulfilled") {
    browseCodes = browseSettled.value;
  } else {
    diag.catalog.browseFailed = true;
    const err = browseSettled.reason;
    if (searchRows.length > 0) {
      logger.warn(
        { err },
        "Browse index failed; continuing with vacations search codes only"
      );
    } else {
      throw err instanceof Error
        ? err
        : new Error(`NCL browse + vacations both failed: ${String(err)}`);
    }
  }

  const byCode = new Map<string, VacationsSearchItinerary>();
  for (const row of searchRows) {
    if (row.code && !byCode.has(row.code)) byCode.set(row.code, row);
  }
  const allCodes = [
    ...new Set<string>([...browseCodes, ...byCode.keys()]),
  ];
  if (allCodes.length === 0) {
    throw new Error("NCL catalog empty: vacations search and browse both returned no codes");
  }
  diag.catalog.vacationsRows = searchRows.length;
  diag.catalog.vacationsUniqueCodes = byCode.size;
  diag.catalog.browseUniqueCodes = browseCodes.length;
  diag.catalog.mergedUniqueCodes = allCodes.length;
  logger.info(
    {
      vacationsRows: searchRows.length,
      vacationsUniqueCodes: byCode.size,
      browseUniqueCodes: browseCodes.length,
      mergedUniqueCodes: allCodes.length,
    },
    "NCL catalog: vacations search + browse codes merged"
  );

  const sailings: Sailing[] = [];
  const exactSeen = new Set<string>();
  const filterLower = shipFilter?.toLowerCase();
  const packageEventsCache = new Map<string, VbPackageEventDay[] | null>();

  for (let i = 0; i < allCodes.length; i += NCL_SCRAPE_CONCURRENCY) {
    const batch = allCodes.slice(i, i + NCL_SCRAPE_CONCURRENCY);
    const batchResults = await Promise.all(batch.map(async (code) => {
      const searchRow = byCode.get(code);
      const itinerary = await fetchVbItinerary(code, diag);
      if (!itinerary) {
        diag.processing.codesNoItinerary++;
        return [];
      }

      const shipRaw = itinerary.ship?.title || searchRow?.ship?.title || "";
      if (!shipRaw) {
        diag.processing.codesNoShipName++;
        return [];
      }
      const shipName = normalizeShipTitle(shipRaw, config);
      if (filterLower && shipName.toLowerCase() !== filterLower) return [];

      const sailingsResp = await fetchVbSailings(code, diag);
      if (!sailingsResp) {
        diag.processing.vbSailingsFetchFailed++;
      }
      const candidates = sailingsResp?.results ?? [];
      if (sailingsResp && candidates.length === 0) {
        diag.processing.codesZeroSailingResults++;
      }
      const out: Sailing[] = [];

      for (const r of candidates) {
        const s = r.sailing;
        if (!s?.packageId) continue;
        const startMs = parseIsoMs(s.vacationStartDate ?? s.sailStartDate);
        const endMs = parseIsoMs(s.vacationEndDate ?? s.sailEndDate);
        if (!startMs || !endMs) {
          diag.processing.sailingPackagesNoDates++;
          continue;
        }
        if (startMs < winStartMs || startMs > winEndMs) {
          diag.processing.sailingPackagesOutsideWindow++;
          continue;
        }

        const departureDate = ymdFromIso(s.vacationStartDate ?? s.sailStartDate!);
        const returnDate = ymdFromIso(s.vacationEndDate ?? s.sailEndDate!);
        const duration = Math.max(
          1,
          Math.round((endMs - startMs) / (24 * 60 * 60 * 1000))
        );

        const eventKey = `${code}|${s.packageId}`;
        let eventDays = packageEventsCache.get(eventKey);
        if (eventDays === undefined) {
          eventDays = await fetchVbPackageEvents(code, s.packageId, diag);
          packageEventsCache.set(eventKey, eventDays);
          if (eventDays === null) {
            diag.processing.packageEventsFetchFailed++;
          }
        }

        let ports = eventDays ? buildPortCallsFromEvents(eventDays) : [];
        if (ports.length === 0) {
          ports = buildPortCallsFallback(itinerary, departureDate);
        }
        if (ports.length === 0) continue;

        const itineraryName =
          normalizeTitle(itinerary.title) ||
          searchRow?.title?.trim() ||
          `${normalizeDurationDays(itinerary.duration) || searchRow?.duration?.days || duration}-Day Cruise`;
        const departurePort = itinerary.startingLocation?.trim() ||
          searchRow?.startingLocation?.trim() ||
          ports[0]?.port ||
          "";
        const departureTime = ports[0]?.departure;
        const returnTime = ports[ports.length - 1]?.arrival;

        const sailing: Sailing = {
          shipName,
          departureDate,
          returnDate,
          duration,
          itineraryName,
          departurePort,
          ports,
          url: `${NCL_ORIGIN}/vacation-builder/planning/cruiseItinerary?itineraryCode=${encodeURIComponent(code)}&packageId=${encodeURIComponent(s.packageId)}&guests=2&stateroomTypeCode=INSIDE`,
        };
        if (departureTime) sailing.departureTime = departureTime;
        if (returnTime) sailing.returnTime = returnTime;

        const fp = exactCruiseFingerprint(sailing);
        if (exactSeen.has(fp)) {
          diag.processing.sailingsSkippedDuplicateFingerprint++;
          continue;
        }
        exactSeen.add(fp);
        out.push(sailing);
      }

      return out;
    }));

    for (const rows of batchResults) sailings.push(...rows);

    logger.debug(
      {
        processed: Math.min(i + NCL_SCRAPE_CONCURRENCY, allCodes.length),
        total: allCodes.length,
      },
      "Vacation-builder itinerary batches processed"
    );
    await sleep(NCL_SCRAPE_BATCH_DELAY_MS);
  }

  sailings.sort((a, b) => {
    const c = a.departureDate.localeCompare(b.departureDate);
    if (c !== 0) return c;
    const r = a.returnDate.localeCompare(b.returnDate);
    if (r !== 0) return r;
    return a.shipName.localeCompare(b.shipName);
  });

  const uniqueShips = [...new Set(sailings.map((s) => s.shipName))].sort();

  const blockedLike =
    (diag.http.statusHistogram["403"] ?? 0) + (diag.http.statusHistogram["429"] ?? 0);
  logger.info(
    {
      sailings: sailings.length,
      ships: uniqueShips.length,
      diagnostics: diag,
      note:
        blockedLike > 0
          ? "Non-zero 403/429 counts usually explain fewer sailings vs a clean run; compare diagnostics between runs."
          : "No 403/429 in this run; if counts still differ vs another run, compare codesNoItinerary / vbSailingsFetchFailed.",
    },
    "NCL vacations/vacation-builder scrape complete"
  );

  return {
    cruiseLine: config.displayName,
    scrapedAt: now.toISOString(),
    windowStart: windowStart.toISOString().split("T")[0],
    windowEnd: windowEnd.toISOString().split("T")[0],
    totalSailings: sailings.length,
    ships: uniqueShips,
    sailings,
    scrapeDiagnostics: diag,
  };
}
