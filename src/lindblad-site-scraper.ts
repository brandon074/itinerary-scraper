/**
 * Lindblad Expeditions — scrape from expeditions.com public data.
 *
 * Algolia `prod_seaware_EXPEDITIONS` lists expeditions, ships, and departures.
 * For sync we only need topic title + start date, so this scraper intentionally
 * emits minimal sailing fields.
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
import {
  lindbladExpeditionsTargetShipNames,
  lindbladPrefixedExternalId,
} from "./lines/lindblad";
import type { CruiseLineConfig, Sailing, ScrapeResult } from "./types";

const logger = pino({ level: process.env.LOG_LEVEL ?? "info" });

const EXPEDITIONS_ORIGIN = "https://www.expeditions.com";

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_ALGOLIA_APP_ID = "PRRU6FNC68";
const DEFAULT_ALGOLIA_SEARCH_KEY = "9aac505f64d1e352f33780d96ab65b08";
const DEFAULT_ALGOLIA_INDEX = "prod_seaware_EXPEDITIONS";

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
    "Lindblad expeditions.com scrape (Algolia minimal fields)"
  );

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

    const itineraryName = hit.name?.trim() || "Expedition";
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

      const sailing: Sailing = {
        shipName,
        departureDate,
        returnDate: departureDate,
        duration: 1,
        itineraryName,
        departurePort: "",
        ports: [],
        url: expeditionUrl,
        externalID: dep.departureId?.trim()
          ? lindbladPrefixedExternalId(shipName, dep.departureId)
          : undefined,
      };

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
      departureRowsSeen: seenDeparture.size,
      lindbladTargetShipAllowlist: useTargetShipAllowlist,
      lindbladAllowAllShips: allowAllShips,
      lindbladMinimalFieldsOnly: true,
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
