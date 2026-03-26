import * as fs from "fs";
import * as path from "path";
import type { ScrapeResult } from "../types";
import type { CruiseLineConfig } from "../types";
import { scrapeAll } from "../scraper";
import { resolveDbConfig, loadDbData, applySailingTimeUpdates, applyPortCallTimeUpdates, applyPortCallNameUpdates, applySailingTitleUpdates } from "./db";
import { computeDiff, parseTopicTitle } from "./compare";
import { formatDiffReport, printDiffReport } from "./report";
import { portTimezone } from "./timezones";
import { localToUtcDateTime } from "./utcToLocal";
import type { DiffResult, ChangedSailing, SailingTimeUpdate, PortCallTimeUpdate, PortCallNameUpdate, SailingTitleUpdate } from "./types";

export interface DiffOptions {
  lineId: string;
  config: CruiseLineConfig;
  days: number;
  env: string;
  fromFile?: string;
  jsonOutput?: boolean;
  noColor?: boolean;
  /** If set, write the diff report (text or JSON) here instead of stdout. */
  outFile?: string;
  apply?: boolean;
  applyShipFilter?: string;
}

/**
 * Run the full diff pipeline:
 *  1. Load scraped data (from file or live scrape)
 *  2. Load DB data for the same window
 *  3. Compute diff
 *  4. Print report
 */
export async function runDiff(options: DiffOptions): Promise<DiffResult> {
  const {
    lineId, config, days, env, fromFile, jsonOutput, noColor, outFile,
    apply, applyShipFilter,
  } = options;

  // ── Step 1: Load scraped data ──
  let scrapeResult: ScrapeResult;

  if (fromFile) {
    console.log(`Loading scraped data from: ${fromFile}`);
    const raw = fs.readFileSync(fromFile, "utf-8");
    scrapeResult = JSON.parse(raw) as ScrapeResult;
    console.log(
      `Loaded ${scrapeResult.totalSailings} sailings for ${scrapeResult.cruiseLine}`
    );
    console.log(
      `Scrape window: ${scrapeResult.windowStart} to ${scrapeResult.windowEnd}`
    );
  } else {
    console.log(`Scraping ${config.displayName} (${days} days)...`);
    scrapeResult = await scrapeAll(config, days, applyShipFilter);
    console.log(`Scraped ${scrapeResult.totalSailings} sailings.`);
  }

  // ── Step 2: Resolve DB config and load data ──
  const dbConfig = await resolveDbConfig(lineId, env);
  console.log(
    `Connecting to ${env} database "${dbConfig.database}" at ${dbConfig.host}:${dbConfig.port}...`
  );

  const dbData = await loadDbData(
    dbConfig,
    scrapeResult.windowStart,
    scrapeResult.windowEnd
  );

  console.log(
    `Loaded ${dbData.ships.length} ships and ${dbData.sailings.length} sailings from DB.`
  );

  // ── Step 3: Compute diff ──
  const diffResult = computeDiff(
    config.displayName,
    scrapeResult,
    dbData
  );

  // ── Step 4: Output ──
  if (outFile) {
    const parent = path.dirname(outFile);
    if (parent !== "." && parent !== "") {
      fs.mkdirSync(parent, { recursive: true });
    }
    if (jsonOutput) {
      fs.writeFileSync(outFile, JSON.stringify(diffResult, null, 2), "utf-8");
    } else {
      fs.writeFileSync(
        outFile,
        formatDiffReport(diffResult, { color: false }),
        "utf-8"
      );
    }
    console.log(`Diff report written to: ${path.resolve(outFile)}`);
  } else if (jsonOutput) {
    // Strip non-serializable objects (DbSailing/DbPortCall contain Date objects)
    console.log(JSON.stringify(diffResult, null, 2));
  } else {
    printDiffReport(diffResult, { color: !noColor });
  }

  // ── Step 5: Apply time updates (if --apply) ──
  if (apply) {
    console.log("\n─── Apply ───");
    if (applyShipFilter) {
      console.log(`Ship filter: "${applyShipFilter}"`);
    }

    // 5a: Sailing-level time updates (Topic.startDateTime / endDateTime)
    const sailingUpdates = buildSailingTimeUpdates(diffResult.changedSailings, applyShipFilter);

    if (sailingUpdates.length > 0) {
      console.log(`\nSailing time updates (${sailingUpdates.length}):`);
      for (const u of sailingUpdates) {
        console.log(`  ${u.description}`);
      }
      const sailingCount = await applySailingTimeUpdates(dbConfig, sailingUpdates);
      console.log(`  → Applied ${sailingCount} sailing update(s).`);
    } else {
      console.log("\nNo sailing-level time changes to apply.");
    }

    // 5b: Port call time updates (TopicItem.startDateTime / endDateTime)
    const portUpdates = buildPortCallTimeUpdates(diffResult.changedSailings, applyShipFilter);

    if (portUpdates.length > 0) {
      console.log(`\nPort call time updates (${portUpdates.length}):`);
      for (const u of portUpdates) {
        console.log(`  ${u.description}`);
      }
      const portCount = await applyPortCallTimeUpdates(dbConfig, portUpdates);
      console.log(`  → Applied ${portCount} port call time update(s).`);
    } else {
      console.log("\nNo port call time changes to apply.");
    }

    // 5c: Port call name updates (TopicItem.title)
    const nameUpdates = buildPortCallNameUpdates(diffResult.changedSailings, applyShipFilter);

    if (nameUpdates.length > 0) {
      console.log(`\nPort call name updates (${nameUpdates.length}):`);
      for (const u of nameUpdates) {
        console.log(`  ${u.description}`);
      }
      const nameCount = await applyPortCallNameUpdates(dbConfig, nameUpdates);
      console.log(`  → Applied ${nameCount} port call name update(s).`);
    } else {
      console.log("\nNo port call name changes to apply.");
    }

    // 5d: Sailing title updates (Topic.title — itinerary name changes)
    const titleUpdates = buildSailingTitleUpdates(diffResult.changedSailings, applyShipFilter);

    if (titleUpdates.length > 0) {
      console.log(`\nSailing title updates (${titleUpdates.length}):`);
      for (const u of titleUpdates) {
        console.log(`  ${u.description}`);
      }
      const titleCount = await applySailingTitleUpdates(dbConfig, titleUpdates);
      console.log(`  → Applied ${titleCount} sailing title update(s).`);
    } else {
      console.log("\nNo sailing title changes to apply.");
    }

    const total = sailingUpdates.length + portUpdates.length + nameUpdates.length + titleUpdates.length;
    if (total === 0) {
      console.log("\nNo changes to apply.");
    }
  }

  return diffResult;
}

// ─── Apply helpers ─────────────────────────────────────────────────

/**
 * Extract sailing-level time updates from changed sailings.
 *
 * Only picks up `departureTime` and `returnTime` field diffs. For each
 * changed sailing with time diffs, converts the scraped local time back
 * to UTC using the departure port timezone.
 *
 * @param shipFilter  If set, only include sailings for this ship (case-insensitive).
 */
function buildSailingTimeUpdates(
  changedSailings: ChangedSailing[],
  shipFilter?: string
): SailingTimeUpdate[] {
  const updates: SailingTimeUpdate[] = [];

  for (const cs of changedSailings) {
    // Filter by ship name if provided
    if (shipFilter && cs.shipName.toLowerCase() !== shipFilter.toLowerCase()) {
      continue;
    }

    // Use scraped departure port for timezone — must match compare.ts which
    // uses portTimezone(scraped.departurePort) to detect the diff.
    const departureTz = portTimezone(cs.scrapedSailing.departurePort);

    const departureTimeDiff = cs.fieldDiffs.find((d) => d.field === "departureTime");
    const returnTimeDiff = cs.fieldDiffs.find((d) => d.field === "returnTime");

    if (!departureTimeDiff && !returnTimeDiff) continue;

    const update: SailingTimeUpdate = {
      idTopic: cs.dbSailing.idTopic,
      shipName: cs.shipName,
      departureDate: cs.departureDate,
      description: "",
    };

    const parts: string[] = [];

    if (departureTimeDiff && departureTimeDiff.scrapedValue) {
      const newUtc = localToUtcDateTime(
        cs.scrapedSailing.departureDate,
        departureTimeDiff.scrapedValue as string,
        departureTz
      );
      update.startDateTime = newUtc;
      parts.push(
        `departure ${departureTimeDiff.dbValue} → ${departureTimeDiff.scrapedValue}`
      );
    }

    if (returnTimeDiff && returnTimeDiff.scrapedValue) {
      const returnDate = cs.scrapedSailing.returnDate;
      const newUtc = localToUtcDateTime(
        returnDate,
        returnTimeDiff.scrapedValue as string,
        departureTz
      );
      update.endDateTime = newUtc;
      parts.push(
        `return ${returnTimeDiff.dbValue} → ${returnTimeDiff.scrapedValue}`
      );
    }

    update.description =
      `[${cs.shipName}] ${cs.departureDate} (Topic ${cs.dbSailing.idTopic}): ` +
      parts.join(", ");

    updates.push(update);
  }

  return updates;
}

/**
 * Extract port-call-level time updates from changed sailings.
 *
 * For each changed sailing, iterates over its portCallDiffs of type "changed"
 * that have arrival/departure field diffs. Converts the scraped local times
 * to UTC using the port's own timezone.
 *
 * DB column mapping (TopicItem):
 *   - Departure day (day 1, departure only): startDateTime = departure time
 *   - Return day (last port, arrival only):  startDateTime = arrival time
 *   - Regular port:  startDateTime = arrival,  endDateTime = departure
 *
 * @param shipFilter  If set, only include sailings for this ship (case-insensitive).
 */
function buildPortCallTimeUpdates(
  changedSailings: ChangedSailing[],
  shipFilter?: string
): PortCallTimeUpdate[] {
  const updates: PortCallTimeUpdate[] = [];

  for (const cs of changedSailings) {
    if (shipFilter && cs.shipName.toLowerCase() !== shipFilter.toLowerCase()) {
      continue;
    }

    for (const pcd of cs.portCallDiffs) {
      if (pcd.type !== "changed" || !pcd.fieldDiffs || !pcd.dbPort || !pcd.scrapedPort) {
        continue;
      }

      const arrivalDiff = pcd.fieldDiffs.find((d) => d.field === "arrival");
      const departureDiff = pcd.fieldDiffs.find((d) => d.field === "departure");

      // Only process arrival/departure time changes (skip portName-only changes)
      if (!arrivalDiff && !departureDiff) continue;

      const sp = pcd.scrapedPort;
      const dbPc = pcd.dbPort;
      const portDate = sp.date ?? cs.departureDate;
      // Use DB port name for timezone lookup — it's shorter and more reliable,
      // and matches what the diff comparison uses for the reverse (UTC→local)
      // conversion.  This ensures round-trip consistency.
      const tz = portTimezone(dbPc.title);

      const update: PortCallTimeUpdate = {
        idTopicItem: dbPc.idTopicItem,
        idTopic: dbPc.idTopic,
        shipName: cs.shipName,
        departureDate: cs.departureDate,
        portName: sp.port,
        description: "",
      };

      const parts: string[] = [];

      // Determine the port's role in the itinerary
      const isDepartureDay = sp.day === 1 && !sp.arrival && sp.departure;
      const scrapedPorts = cs.scrapedSailing.ports;
      const isReturnDay =
        sp === scrapedPorts[scrapedPorts.length - 1] &&
        sp.arrival &&
        !sp.departure;

      if (isDepartureDay) {
        // Day 1: startDateTime = departure time
        if (departureDiff) {
          if (departureDiff.scrapedValue) {
            const newUtc = localToUtcDateTime(
              portDate,
              departureDiff.scrapedValue as string,
              tz
            );
            update.startDateTime = newUtc;
          } else {
            // Scraped has no departure → clear the DB value
            update.startDateTime = null;
          }
          parts.push(`departure ${departureDiff.dbValue} → ${departureDiff.scrapedValue ?? "(empty)"}`);
        }
      } else if (isReturnDay) {
        // Last port: startDateTime = arrival time
        if (arrivalDiff) {
          if (arrivalDiff.scrapedValue) {
            const newUtc = localToUtcDateTime(
              portDate,
              arrivalDiff.scrapedValue as string,
              tz
            );
            update.startDateTime = newUtc;
          } else {
            update.startDateTime = null;
          }
          parts.push(`arrival ${arrivalDiff.dbValue} → ${arrivalDiff.scrapedValue ?? "(empty)"}`);
        }
      } else {
        // Regular port: startDateTime = arrival, endDateTime = departure
        if (arrivalDiff) {
          if (arrivalDiff.scrapedValue) {
            const newUtc = localToUtcDateTime(
              portDate,
              arrivalDiff.scrapedValue as string,
              tz
            );
            update.startDateTime = newUtc;
          } else {
            update.startDateTime = null;
          }
          parts.push(`arrival ${arrivalDiff.dbValue} → ${arrivalDiff.scrapedValue ?? "(empty)"}`);
        }
        if (departureDiff) {
          if (departureDiff.scrapedValue) {
            const newUtc = localToUtcDateTime(
              portDate,
              departureDiff.scrapedValue as string,
              tz
            );
            update.endDateTime = newUtc;
          } else {
            update.endDateTime = null;
          }
          parts.push(`departure ${departureDiff.dbValue} → ${departureDiff.scrapedValue ?? "(empty)"}`);
        }
      }

      if (parts.length === 0) continue;

      update.description =
        `[${cs.shipName}] ${cs.departureDate} — ${sp.port} (TopicItem ${dbPc.idTopicItem}): ` +
        parts.join(", ");

      updates.push(update);
    }
  }

  return updates;
}

/**
 * Extract port-call name updates from changed sailings.
 *
 * For each changed sailing, finds portCallDiffs of type "changed" that have
 * a `portName` field diff.  The new name written to `TopicItem.title` is the
 * first comma segment of the scraped port name (matching the short-name
 * convention used by the DB).
 *
 * @param shipFilter  If set, only include sailings for this ship (case-insensitive).
 */
function buildPortCallNameUpdates(
  changedSailings: ChangedSailing[],
  shipFilter?: string
): PortCallNameUpdate[] {
  const updates: PortCallNameUpdate[] = [];

  for (const cs of changedSailings) {
    if (shipFilter && cs.shipName.toLowerCase() !== shipFilter.toLowerCase()) {
      continue;
    }

    for (const pcd of cs.portCallDiffs) {
      if (pcd.type !== "changed" || !pcd.fieldDiffs || !pcd.dbPort || !pcd.scrapedPort) {
        continue;
      }

      const nameDiff = pcd.fieldDiffs.find((d) => d.field === "portName");
      if (!nameDiff) continue;

      const dbPc = pcd.dbPort;
      const scrapedFullName = (nameDiff.scrapedValue as string).trim();

      // Use the first comma segment of the scraped name to match the DB's
      // short-name convention (e.g. "Kings Wharf, Bermuda" → "Kings Wharf").
      const newName = scrapedFullName.split(",")[0].trim();

      // Skip if the extracted name would be identical to what's already in DB
      if (newName === dbPc.title.trim()) continue;

      updates.push({
        idTopicItem: dbPc.idTopicItem,
        idTopic: dbPc.idTopic,
        shipName: cs.shipName,
        departureDate: cs.departureDate,
        oldName: dbPc.title,
        newName,
        description:
          `[${cs.shipName}] ${cs.departureDate} — TopicItem ${dbPc.idTopicItem}: ` +
          `"${dbPc.title}" → "${newName}"`,
      });
    }
  }

  return updates;
}

/**
 * Extract sailing title updates from changed sailings.
 *
 * For each changed sailing with an `itineraryName` field diff, reconstructs
 * the Topic.title by replacing the itinerary name portion while keeping the
 * existing duration and departure port from the DB title.
 *
 * DB title format: "{duration}-day {itineraryName} from {departurePort}"
 *
 * @param shipFilter  If set, only include sailings for this ship (case-insensitive).
 */
function buildSailingTitleUpdates(
  changedSailings: ChangedSailing[],
  shipFilter?: string
): SailingTitleUpdate[] {
  const updates: SailingTitleUpdate[] = [];

  for (const cs of changedSailings) {
    if (shipFilter && cs.shipName.toLowerCase() !== shipFilter.toLowerCase()) {
      continue;
    }

    const itineraryDiff = cs.fieldDiffs.find((d) => d.field === "itineraryName");
    if (!itineraryDiff || !itineraryDiff.scrapedValue) continue;

    const oldTitle = cs.dbSailing.title;

    // Parse the existing DB title to extract duration and departure port
    const parsed = parseTopicTitle(oldTitle);
    if (!parsed) {
      // Can't reconstruct title if the format doesn't match
      console.warn(
        `  [SKIP] Cannot parse Topic.title for Topic ${cs.dbSailing.idTopic}: "${oldTitle}"`
      );
      continue;
    }

    const newItineraryName = (itineraryDiff.scrapedValue as string).trim();
    const newTitle = `${parsed.duration}-day ${newItineraryName} from ${parsed.departurePort}`;

    // Skip if the reconstructed title is identical
    if (newTitle === oldTitle) continue;

    updates.push({
      idTopic: cs.dbSailing.idTopic,
      shipName: cs.shipName,
      departureDate: cs.departureDate,
      oldTitle,
      newTitle,
      description:
        `[${cs.shipName}] ${cs.departureDate} (Topic ${cs.dbSailing.idTopic}): ` +
        `"${oldTitle}" → "${newTitle}"`,
    });
  }

  return updates;
}

