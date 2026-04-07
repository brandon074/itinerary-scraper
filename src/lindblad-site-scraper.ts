/**
 * Lindblad Expeditions — scrape from expeditions.com public data.
 *
 * Algolia `prod_seaware_EXPEDITIONS` lists expeditions, ships, duration, prices, and
 * departures. Each `/expeditions/{slug}` page is fetched once per product to read
 * `__NEXT_DATA__` for **embark/disembark places only** (first itinerary’s start/end —
 * not the full day-by-day course).
 *
 * Throttle with `LINDBLAD_SCRAPE_DELAY_MS` (default 600) between expedition page requests.
 *
 * Override Algolia via env: LINDBLAD_ALGOLIA_APP_ID, LINDBLAD_ALGOLIA_SEARCH_KEY,
 * LINDBLAD_ALGOLIA_INDEX (defaults match the live booking app).
 *
 * By default only the expeditions.com target fleet ships are scraped (see
 * `lindbladExpeditionsTargetShipNames` in `lines/lindblad.ts`). Set
 * `LINDBLAD_ALLOW_ALL_SHIPS=1` to include every vessel (e.g. Delfin II/III, land-only).
 * A CLI `shipFilter` still limits to a single named ship and overrides the allowlist.
 */

import { request } from "undici";
import pino from "pino";
import { lindbladExpeditionsTargetShipNames } from "./lines/lindblad";
import type { CruiseLineConfig, PortCall, Sailing, ScrapeResult } from "./types";

const logger = pino({ level: process.env.LOG_LEVEL ?? "info" });

const EXPEDITIONS_ORIGIN = "https://www.expeditions.com";

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_ALGOLIA_APP_ID = "PRRU6FNC68";
const DEFAULT_ALGOLIA_SEARCH_KEY = "9aac505f64d1e352f33780d96ab65b08";
const DEFAULT_ALGOLIA_INDEX = "prod_seaware_EXPEDITIONS";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function algoliaConfig(): { appId: string; apiKey: string; index: string } {
  return {
    appId: process.env.LINDBLAD_ALGOLIA_APP_ID || DEFAULT_ALGOLIA_APP_ID,
    apiKey: process.env.LINDBLAD_ALGOLIA_SEARCH_KEY || DEFAULT_ALGOLIA_SEARCH_KEY,
    index: process.env.LINDBLAD_ALGOLIA_INDEX || DEFAULT_ALGOLIA_INDEX,
  };
}

interface AlgoliaDepartureDate {
  departureId: string;
  dateFromTimestamp: number;
  shipName: string;
}

interface AlgoliaExpeditionHit {
  objectID: string;
  productType?: string;
  name: string;
  pageSlug: string;
  duration?: number;
  durationString?: string;
  departureDates?: AlgoliaDepartureDate[];
  ships?: Array<{ name?: string; code?: string }>;
  lowestDiscountedPrice?: number;
  lowestFullPrice?: number;
}

interface AlgoliaResponse {
  hits: AlgoliaExpeditionHit[];
  nbHits: number;
  nbPages: number;
  page: number;
}

async function algoliaSearch(params: string): Promise<AlgoliaResponse> {
  const { appId, apiKey, index } = algoliaConfig();
  const url = `https://${appId}-dsn.algolia.net/1/indexes/${encodeURIComponent(index)}/query`;
  const { statusCode, body } = await request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Algolia-Application-Id": appId,
      "X-Algolia-API-Key": apiKey,
      "User-Agent": USER_AGENT,
    },
    body: JSON.stringify({ params }),
  });
  const text = await body.text();
  if (statusCode !== 200) {
    throw new Error(`Algolia HTTP ${statusCode}: ${text.slice(0, 200)}`);
  }
  return JSON.parse(text) as AlgoliaResponse;
}

async function fetchAllExpeditionHits(shipFilter?: string): Promise<AlgoliaExpeditionHit[]> {
  const facet =
    shipFilter && shipFilter.trim()
      ? `&facetFilters=${encodeURIComponent(
          JSON.stringify([[`ships.name:${shipFilter.trim()}`]])
        )}`
      : "";
  const first = await algoliaSearch(`hitsPerPage=1000&page=0${facet}`);
  const out = [...first.hits];
  for (let p = 1; p < first.nbPages; p++) {
    const page = await algoliaSearch(`hitsPerPage=1000&page=${p}${facet}`);
    out.push(...page.hits);
  }
  return out;
}

/** Parse ship from Algolia `National Geographic Delfina|2026-07` (month suffix only → no ship). */
function shipFromDepartureShipName(shipName: string): string {
  const pipe = shipName.indexOf("|");
  const left = (pipe >= 0 ? shipName.slice(0, pipe) : shipName).trim();
  return left;
}

/** First ship on the expedition record (used when a departure has no vessel — e.g. land tours). */
function primaryShipFromHit(hit: AlgoliaExpeditionHit): string | null {
  for (const s of hit.ships ?? []) {
    const n = (s.name ?? "").trim();
    if (n) return n;
  }
  return null;
}

/**
 * Algolia often leaves `departureDates[].shipName` empty for land-only products; the site ship
 * filter still lists “NG …” only for voyages with a vessel. Fall back to expedition `ships[]`,
 * then a fixed land label so JSON never has blank `shipName`.
 */
function resolveShipNameForDeparture(
  dep: AlgoliaDepartureDate,
  hit: AlgoliaExpeditionHit
): string {
  const fromDep = shipFromDepartureShipName(dep.shipName ?? "");
  if (fromDep) return fromDep;
  const fromHit = primaryShipFromHit(hit);
  if (fromHit) return fromHit;
  return process.env.LINDBLAD_LAND_SHIP_LABEL?.trim() || "Land program";
}

function ymdFromUnixSeconds(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

function addDaysYmd(ymd: string, add: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + add));
  return dt.toISOString().slice(0, 10);
}

function durationDaysFromHit(hit: AlgoliaExpeditionHit): number {
  const d = hit.duration;
  return typeof d === "number" && d > 0 ? d : 1;
}

/** Start/end from CMS; bidirectional products may list two itineraries — we use the first. */
interface ExpeditionEndpoints {
  startPlace: string;
  endPlace: string;
  durationDays: number;
}

function contentfulString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function extractNextDataJson(html: string): unknown | null {
  const m = html.match(
    /<script id="__NEXT_DATA__" type="application\/json">([^<]+)<\/script>/
  );
  if (!m) return null;
  try {
    return JSON.parse(m[1]!);
  } catch {
    return null;
  }
}

function parseExpeditionEndpointsFromNextData(
  data: unknown
): ExpeditionEndpoints | null {
  if (!data || typeof data !== "object") return null;
  const root = data as Record<string, unknown>;
  const props = root.props as Record<string, unknown> | undefined;
  const pageProps = props?.pageProps as Record<string, unknown> | undefined;
  const page = pageProps?.page as Record<string, unknown> | undefined;
  const expedition = page?.expedition as Record<string, unknown> | undefined;
  if (!expedition) return null;

  const durationDays =
    typeof expedition.duration === "number" && expedition.duration > 0
      ? expedition.duration
      : 1;

  const itinerariesColl = expedition.itinerariesCollection as
    | { items?: unknown[] }
    | undefined;
  const firstIt = (itinerariesColl?.items?.[0] ?? {}) as Record<string, unknown>;

  const startLoc = contentfulString(firstIt.startLocation);
  const endLoc = contentfulString(firstIt.endLocation);
  const startPort = contentfulString(
    (firstIt.startPort as { displayName?: string } | undefined)?.displayName
  );
  const endPort = contentfulString(
    (firstIt.endPort as { displayName?: string } | undefined)?.displayName
  );

  const startPlace = startLoc || startPort;
  const endPlace = endLoc || endPort;
  if (!startPlace && !endPlace) return null;

  return {
    startPlace,
    endPlace,
    durationDays,
  };
}

function portCallsForStartEnd(
  startPlace: string,
  endPlace: string,
  durationDays: number
): PortCall[] {
  const s = startPlace.trim();
  const e = endPlace.trim();
  if (!s && !e) return [];
  if (s && e && s !== e) {
    return [
      { day: 1, port: s, isSeaDay: false },
      { day: Math.max(1, durationDays), port: e, isSeaDay: false },
    ];
  }
  const one = s || e;
  return [{ day: 1, port: one, isSeaDay: false }];
}

const expeditionEndpointsCache = new Map<string, ExpeditionEndpoints | null>();

async function loadExpeditionEndpointsForSlug(
  pageSlug: string
): Promise<{ parsed: ExpeditionEndpoints | null; fetchedNetwork: boolean }> {
  const key = pageSlug;
  if (expeditionEndpointsCache.has(key)) {
    return { parsed: expeditionEndpointsCache.get(key)!, fetchedNetwork: false };
  }

  await sleep(parseInt(process.env.LINDBLAD_SCRAPE_DELAY_MS ?? "600", 10));

  const url = `${EXPEDITIONS_ORIGIN}/expeditions/${encodeURIComponent(pageSlug)}`;
  logger.debug({ url }, "Lindblad expedition page (endpoints only)");
  const { statusCode, body } = await request(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "text/html" },
  });
  const html = await body.text();
  if (statusCode !== 200) {
    logger.warn({ url, statusCode }, "Expedition page fetch failed");
    expeditionEndpointsCache.set(key, null);
    return { parsed: null, fetchedNetwork: true };
  }

  const json = extractNextDataJson(html);
  const parsed = json ? parseExpeditionEndpointsFromNextData(json) : null;
  expeditionEndpointsCache.set(key, parsed);
  return { parsed, fetchedNetwork: true };
}

function hitMatchesShipFilter(
  hit: AlgoliaExpeditionHit,
  filterLower: string
): boolean {
  const ships = hit.ships ?? [];
  return ships.some((s) => (s.name ?? "").toLowerCase() === filterLower);
}

function departureMatchesShipFilter(
  dep: AlgoliaDepartureDate,
  filterLower: string
): boolean {
  return shipFromDepartureShipName(dep.shipName).toLowerCase() === filterLower;
}

function normalizedShipKey(name: string): string {
  return name.trim().toLowerCase();
}

function departureMatchesAllowlist(
  dep: AlgoliaDepartureDate,
  hit: AlgoliaExpeditionHit,
  allowedLower: Set<string>
): boolean {
  return allowedLower.has(
    normalizedShipKey(resolveShipNameForDeparture(dep, hit))
  );
}

function hitMatchesAllowlist(
  hit: AlgoliaExpeditionHit,
  allowedLower: Set<string>
): boolean {
  for (const s of hit.ships ?? []) {
    const n = normalizedShipKey(s.name ?? "");
    if (n && allowedLower.has(n)) return true;
  }
  for (const dep of hit.departureDates ?? []) {
    if (departureMatchesAllowlist(dep, hit, allowedLower)) return true;
  }
  return false;
}

/**
 * Scrape Lindblad sailings for the given date window.
 */
export async function scrapeLindbladOfficialSite(
  config: CruiseLineConfig,
  days: number,
  shipFilter?: string
): Promise<ScrapeResult> {
  const now = new Date();
  const windowStart = new Date(now);
  windowStart.setUTCHours(0, 0, 0, 0);
  const windowEnd = new Date(windowStart);
  windowEnd.setUTCDate(windowEnd.getUTCDate() + days);

  const winStartSec = Math.floor(windowStart.getTime() / 1000);
  const winEndSec = Math.floor(windowEnd.getTime() / 1000);
  const winStartYmd = windowStart.toISOString().slice(0, 10);
  const winEndYmd = windowEnd.toISOString().slice(0, 10);

  const allowAllShips =
    process.env.LINDBLAD_ALLOW_ALL_SHIPS === "1" ||
    process.env.LINDBLAD_ALLOW_ALL_SHIPS === "true";
  const filterLower = shipFilter?.toLowerCase().trim() ?? "";
  const useTargetShipAllowlist = !filterLower && !allowAllShips;
  const allowedShipLower = new Set(
    lindbladExpeditionsTargetShipNames.map((s) => normalizedShipKey(s))
  );

  logger.info(
    {
      days,
      window: [winStartYmd, winEndYmd],
      shipFilter: shipFilter ?? null,
      lindbladTargetShipAllowlist: useTargetShipAllowlist,
      lindbladAllowAllShips: allowAllShips,
    },
    "Lindblad expeditions.com scrape (Algolia + embark/disembark from expedition pages)"
  );

  expeditionEndpointsCache.clear();

  let hits = await fetchAllExpeditionHits(
    shipFilter && shipFilter.trim() ? shipFilter.trim() : undefined
  );

  // Facet is exact; if user passed a non-exact name, fall back to all hits and filter.
  if (filterLower && hits.length === 0) {
    logger.warn(
      { shipFilter },
      "No Algolia hits with exact ships.name facet; loading all expeditions and filtering"
    );
    hits = await fetchAllExpeditionHits();
  }

  const sailings: Sailing[] = [];
  const seenDeparture = new Set<string>();
  let expeditionPagesFetched = 0;
  let endpointParseFailures = 0;

  for (const hit of hits) {
    if (filterLower && !hitMatchesShipFilter(hit, filterLower)) {
      // When we loaded all hits, drop expeditions that never use this ship.
      const deps = hit.departureDates ?? [];
      if (!deps.some((d) => departureMatchesShipFilter(d, filterLower))) {
        continue;
      }
    } else if (useTargetShipAllowlist && !hitMatchesAllowlist(hit, allowedShipLower)) {
      continue;
    }

    const pageSlug = hit.pageSlug?.trim();
    if (!pageSlug) continue;

    let endpoints: ExpeditionEndpoints | null = null;
    try {
      const { parsed, fetchedNetwork } = await loadExpeditionEndpointsForSlug(
        pageSlug
      );
      endpoints = parsed;
      if (fetchedNetwork) {
        expeditionPagesFetched++;
        if (!parsed) endpointParseFailures++;
      }
    } catch (err) {
      logger.warn({ pageSlug, err }, "Expedition endpoints parse failed");
      endpointParseFailures++;
    }

    const durationDays =
      endpoints?.durationDays ?? durationDaysFromHit(hit);
    const startPlace = endpoints?.startPlace?.trim() ?? "";
    const endPlace = endpoints?.endPlace?.trim() ?? "";
    const ports = portCallsForStartEnd(startPlace, endPlace, durationDays);
    const departurePort = startPlace || endPlace;

    const itineraryName = hit.name?.trim() || "Expedition";
    const priceFrom =
      hit.lowestDiscountedPrice ?? hit.lowestFullPrice ?? undefined;
    const expeditionUrl = `${EXPEDITIONS_ORIGIN}/expeditions/${pageSlug}`;

    for (const dep of hit.departureDates ?? []) {
      const t = dep.dateFromTimestamp;
      if (t < winStartSec || t > winEndSec) continue;

      const shipName = resolveShipNameForDeparture(dep, hit);
      if (filterLower && shipName.toLowerCase() !== filterLower) continue;
      if (
        useTargetShipAllowlist &&
        !allowedShipLower.has(normalizedShipKey(shipName))
      ) {
        continue;
      }

      if (seenDeparture.has(dep.departureId)) continue;
      seenDeparture.add(dep.departureId);

      const departureDate = ymdFromUnixSeconds(t);
      const returnDate = addDaysYmd(departureDate, Math.max(0, durationDays - 1));

      const sailing: Sailing = {
        shipName,
        departureDate,
        returnDate,
        duration: durationDays,
        itineraryName,
        departurePort,
        ports,
        url: expeditionUrl,
        externalID: dep.departureId?.trim() || undefined,
      };
      if (priceFrom != null) {
        sailing.priceFrom = priceFrom;
        sailing.currency = "USD";
      }

      sailings.push(sailing);
    }
  }

  sailings.sort((a, b) =>
    a.departureDate.localeCompare(b.departureDate) ||
    a.shipName.localeCompare(b.shipName)
  );

  const uniqueShips = [
    ...new Set(sailings.map((s) => s.shipName).filter((n) => n.trim().length > 0)),
  ].sort();

  const result: ScrapeResult = {
    cruiseLine: config.displayName,
    scrapedAt: now.toISOString(),
    windowStart: winStartYmd,
    windowEnd: winEndYmd,
    totalSailings: sailings.length,
    ships: uniqueShips,
    sailings,
    scrapeDiagnostics: {
      algoliaIndex: algoliaConfig().index,
      expeditionHits: hits.length,
      expeditionPagesFetched,
      itineraryNullOrEmpty: endpointParseFailures,
      lindbladEndpointsOnly: true,
      departureRowsSeen: seenDeparture.size,
      lindbladTargetShipAllowlist: useTargetShipAllowlist,
      lindbladAllowAllShips: allowAllShips,
    },
  };

  logger.info(
    {
      sailings: sailings.length,
      ships: uniqueShips.length,
    },
    "Lindblad scrape complete"
  );

  return result;
}
