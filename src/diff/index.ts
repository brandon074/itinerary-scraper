import * as fs from "fs";
import * as path from "path";
import type { ScrapeResult, PortCall } from "../types";
import type { CruiseLineConfig } from "../types";
import { scrapeAll } from "../scraper";
import {
  resolveDbConfig,
  loadDbData,
  applySailingTimeUpdates,
  applyPortCallTimeUpdates,
  applyPortCallNameUpdates,
  applyPortCallReplacements,
  applyNewSailingCreates,
  applyRemovedSailingDeletes,
  applySailingTitleUpdates,
} from "./db";
import type { DbData } from "./db";
import { computeDiff } from "./compare";
import { formatDiffReport, printDiffReport } from "./report";
import { runTopicBookOptions } from "../topic-book-options";
import { lindbladShipTopicEntityForSync } from "../lines/lindblad";
import { portTimezone } from "./timezones";
import { localToUtcDateTime } from "./utcToLocal";
import type {
  DiffResult,
  ChangedSailing,
  SailingTimeUpdate,
  PortCallTimeUpdate,
  PortCallNameUpdate,
  PortCallReplacementUpdate,
  NewSailing,
  NewSailingCreateUpdate,
  RemovedSailing,
  RemovedSailingDeleteUpdate,
  SailingTitleUpdate,
} from "./types";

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
  /** After diff (and apply if enabled), sync TopicBookOptions / CompositeStyle (NCL only today). */
  topicBookOptions?: boolean;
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
    apply, applyShipFilter, topicBookOptions,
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
    scrapeResult.windowEnd,
    lineId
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

    // 5b: Port call time updates (only when port structure is unchanged)
    const portTimeUpdates = buildPortCallTimeUpdates(
      diffResult.changedSailings,
      applyShipFilter
    );
    if (portTimeUpdates.length > 0) {
      console.log(`\nPort call time updates (${portTimeUpdates.length}):`);
      for (const u of portTimeUpdates) {
        console.log(`  ${u.description}`);
      }
      const portTimeCount = await applyPortCallTimeUpdates(dbConfig, portTimeUpdates);
      console.log(`  → Applied ${portTimeCount} port call time update(s).`);
    } else {
      console.log("\nNo port call time changes to apply.");
    }

    // 5c: Port sync replacement (TopicItem rebuild + TopicEntity mapping)
    // Only for structural port changes (added/removed/renamed), not time-only changes.
    const portReplacements = buildPortCallReplacements(
      diffResult.changedSailings,
      applyShipFilter
    );

    if (portReplacements.length > 0) {
      console.log(`\nPort sync replacements (${portReplacements.length}):`);
      for (const u of portReplacements) {
        console.log(`  ${u.description}`);
      }
      const replacedCount = await applyPortCallReplacements(dbConfig, portReplacements);
      console.log(`  → Rebuilt port calls for ${replacedCount} sailing(s).`);
    } else {
      console.log("\nNo port sync replacements to apply.");
    }

    // 5d: Port call name updates (TopicItem.title)
    // NOTE: port names are now applied via full TopicItem rebuild above.
    const nameUpdates: PortCallNameUpdate[] = [];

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

    // 5e: Sailing title updates (Topic.title — itinerary name changes)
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

    // 5f: New sailing creation (Topic + TopicItems)
    const externalIdPrefixByShip = deriveExternalIdPrefixByShip(dbData);
    const existingExternalIds = deriveExistingExternalIds(dbData);
    const newSailingCreates = buildNewSailingCreates(
      lineId,
      diffResult.newSailings,
      externalIdPrefixByShip,
      existingExternalIds,
      applyShipFilter
    );
    if (newSailingCreates.length > 0) {
      console.log(`\nNew sailing creates (${newSailingCreates.length}):`);
      for (const u of newSailingCreates) {
        console.log(`  ${u.description}`);
      }
      const lindbladShipTe = lindbladShipTopicEntityForSync();
      const createdCount = await applyNewSailingCreates(
        dbConfig,
        newSailingCreates,
        lineId === "lindblad" && lindbladShipTe
          ? { shipTopicEntity: lindbladShipTe }
          : undefined
      );
      console.log(`  → Created ${createdCount} new sailing(s).`);
    } else {
      console.log("\nNo new sailings to create.");
    }

    // 5g: Removed sailing deletion (Topic + TopicItems + child topics)
    const removedDeletes = buildRemovedSailingDeletes(diffResult.removedSailings, applyShipFilter);
    if (removedDeletes.length > 0) {
      console.log(`\nRemoved sailing deletes (${removedDeletes.length}):`);
      for (const u of removedDeletes) {
        console.log(`  ${u.description}`);
      }
      const deletedCount = await applyRemovedSailingDeletes(dbConfig, removedDeletes);
      console.log(`  → Deleted ${deletedCount} obsolete sailing(s).`);
    } else {
      console.log("\nNo removed sailings to delete.");
    }

    const total =
      sailingUpdates.length +
      portTimeUpdates.length +
      portReplacements.length +
      nameUpdates.length +
      titleUpdates.length +
      newSailingCreates.length +
      removedDeletes.length;
    if (total === 0) {
      console.log("\nNo changes to apply.");
    }
  }

  if (topicBookOptions) {
    await runTopicBookOptions({
      dbConfig,
      lineId,
      dbEnv: env,
      shipFilter: applyShipFilter,
    });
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

    const embarkLeg = scrapedEmbarkLeg(cs.scrapedSailing.ports);
    const debarkLeg = scrapedDebarkLeg(cs.scrapedSailing.ports);
    const embarkPort = (embarkLeg?.port || cs.scrapedSailing.departurePort).trim();
    const debarkPort = (debarkLeg?.port || "").trim();
    const embarkDate = embarkLeg?.date || cs.scrapedSailing.departureDate;
    const debarkDate = debarkLeg?.date || cs.scrapedSailing.returnDate;
    const embarkTz = portTimezone(embarkPort);
    const debarkTz = portTimezone(debarkPort || embarkPort);
    const normalizedStartTime = embarkLeg?.departure || "00:00";
    const normalizedEndTime = debarkLeg?.arrival || "23:59";

    const departureTimeDiff = cs.fieldDiffs.find((d) => d.field === "departureTime");
    const returnTimeDiff = cs.fieldDiffs.find((d) => d.field === "returnTime");
    const departurePortDiff = cs.fieldDiffs.find((d) => d.field === "departurePort");
    const endPortDiff = cs.fieldDiffs.find((d) => d.field === "endPort");
    const departureDateDiff = cs.fieldDiffs.find((d) => d.field === "departureDate");

    if (
      !departureTimeDiff &&
      !returnTimeDiff &&
      !departurePortDiff &&
      !endPortDiff &&
      !departureDateDiff
    ) continue;

    const update: SailingTimeUpdate = {
      idTopic: cs.dbSailing.idTopic,
      shipName: cs.shipName,
      departureDate: cs.departureDate,
      description: "",
    };

    const parts: string[] = [];

    if (departureTimeDiff || departureDateDiff || departurePortDiff) {
      update.startDateTime = embarkLeg?.departure
        ? localToUtcDateTime(embarkDate, normalizedStartTime, embarkTz)
        : literalUtcDateTime(embarkDate, "00:00");
      parts.push(`startDateTime → ${embarkDate} ${normalizedStartTime}`);
    }

    if (returnTimeDiff || endPortDiff) {
      update.endDateTime = debarkLeg?.arrival
        ? localToUtcDateTime(debarkDate, normalizedEndTime, debarkTz)
        : literalUtcDateTime(debarkDate, "23:59");
      parts.push(`endDateTime → ${debarkDate} ${normalizedEndTime}`);
    }
    if (departurePortDiff && embarkPort) {
      update.startLocation = embarkPort;
      parts.push(`startLocation ${departurePortDiff.dbValue} → ${embarkPort}`);
    }
    if (endPortDiff && debarkPort) {
      update.endLocation = debarkPort;
      parts.push(`endLocation ${endPortDiff.dbValue} → ${debarkPort}`);
    }

    update.description =
      `[${cs.shipName}] ${cs.departureDate} (Topic ${cs.dbSailing.idTopic}): ` +
      parts.join(", ");

    if (
      update.startDateTime === undefined &&
      update.endDateTime === undefined &&
      update.startLocation === undefined &&
      update.endLocation === undefined
    ) {
      continue;
    }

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
    const hasStructuralPortDiff = cs.portCallDiffs.some(
      (pcd) =>
        pcd.type === "added" ||
        pcd.type === "removed" ||
        (pcd.type === "changed" &&
          !!pcd.fieldDiffs?.some((fd) => fd.field === "portName"))
    );
    if (hasStructuralPortDiff) {
      // Port list/name changed; this sailing will use full TopicItem rebuild.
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
        // Day 1: endDateTime = departure time
        if (departureDiff) {
          if (departureDiff.scrapedValue) {
            const newUtc = localToUtcDateTime(
              portDate,
              departureDiff.scrapedValue as string,
              tz
            );
            update.endDateTime = newUtc;
          } else {
            // Scraped has no departure → clear the DB value
            update.endDateTime = null;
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
 * Build full TopicItem replacement payloads for sailings whose port list changed.
 *
 * Trigger:
 *  - Any portCallDiff exists (added/removed/changed), including count mismatch.
 *
 * Behavior:
 *  - Rebuilds all port rows for that Topic from scraped ports so idTopicEntity
 *    can be synced cleanly with current port titles.
 */
function buildPortCallReplacements(
  changedSailings: ChangedSailing[],
  shipFilter?: string
): PortCallReplacementUpdate[] {
  const updates: PortCallReplacementUpdate[] = [];

  for (const cs of changedSailings) {
    if (shipFilter && cs.shipName.toLowerCase() !== shipFilter.toLowerCase()) {
      continue;
    }
    if (!cs.portCallDiffs || cs.portCallDiffs.length === 0) {
      continue;
    }
    const hasStructuralPortDiff = cs.portCallDiffs.some(
      (pcd) =>
        pcd.type === "added" ||
        pcd.type === "removed" ||
        (pcd.type === "changed" &&
          !!pcd.fieldDiffs?.some((fd) => fd.field === "portName"))
    );
    if (!hasStructuralPortDiff) {
      // Same port list/names; apply times via buildPortCallTimeUpdates instead.
      continue;
    }

    const rawPorts = cs.scrapedSailing.ports
      .map((p) => ({ ...p, port: normalizeScrapedPortLabel(p.port) }))
      .filter((p) => !p.isSeaDay && !isNarrativePortLabel(p.port)) // DB topic items represent real ports
      .map((p, idx, arr) => {
        const date = p.date ?? cs.scrapedSailing.departureDate;

        let startDateTime: Date | null = null;
        let endDateTime: Date | null = null;

        const isDepartureDay = p.day === 1 && !p.arrival && !!p.departure;
        const isReturnDay = idx === arr.length - 1 && !!p.arrival && !p.departure;

        if (isDepartureDay) {
          if (p.departure) {
            const tz = portTimezone(p.port);
            // DB convention: first-port departure is stored in endDateTime.
            endDateTime = localToUtcDateTime(date, p.departure, tz);
          }
        } else if (isReturnDay) {
          if (p.arrival) {
            const tz = portTimezone(p.port);
            startDateTime = localToUtcDateTime(date, p.arrival, tz);
          }
        } else {
          if (p.arrival) {
            const tz = portTimezone(p.port);
            startDateTime = localToUtcDateTime(date, p.arrival, tz);
          }
          if (p.departure) {
            const tz = portTimezone(p.port);
            endDateTime = localToUtcDateTime(date, p.departure, tz);
          }
        }

        return {
          title: p.port,
          startDateTime,
          endDateTime,
        };
      });
    const ports = collapseConsecutiveSamePortRows(rawPorts);

    updates.push({
      idTopic: cs.dbSailing.idTopic,
      shipName: cs.shipName,
      departureDate: cs.departureDate,
      ports,
      description:
        `[${cs.shipName}] ${cs.departureDate} (Topic ${cs.dbSailing.idTopic}): ` +
        `rebuild ${ports.length} port call(s)`,
    });
  }

  return updates;
}

function deriveExternalIdPrefixByShip(dbData: DbData): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of dbData.sailings) {
    if (!s.externalID) continue;
    const ship = dbData.shipById.get(s.idTopicEntity);
    if (!ship) continue;
    const m = String(s.externalID).match(/^([A-Za-z]+)/);
    if (!m) continue;
    const key = ship.title.toLowerCase().trim();
    if (!out.has(key)) out.set(key, m[1].toUpperCase());
  }
  return out;
}

function deriveExistingExternalIds(dbData: DbData): Set<string> {
  const out = new Set<string>();
  for (const s of dbData.sailings) {
    if (!s.externalID) continue;
    out.add(String(s.externalID).trim());
  }
  return out;
}

function fallbackShipPrefix(shipName: string): string {
  const words = shipName
    .replace(/[^A-Za-z0-9 ]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const last = words[words.length - 1] ?? shipName;
  const letters = last.replace(/[^A-Za-z]/g, "").toUpperCase();
  return (letters.slice(0, 3) || "CRU").padEnd(3, "X");
}

function yymmdd(isoDate: string): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "000000";
  return `${m[1].slice(2)}${m[2]}${m[3]}`;
}

function allocateExternalId(
  base: string,
  usedInRun: Set<string>,
  existingInDb: Set<string>
): string {
  if (!usedInRun.has(base) && !existingInDb.has(base)) {
    usedInRun.add(base);
    return base;
  }
  let n = 1;
  while (true) {
    const candidate = `${base}${n}`;
    if (!usedInRun.has(candidate) && !existingInDb.has(candidate)) {
      usedInRun.add(candidate);
      return candidate;
    }
    n++;
  }
}

function literalUtcDateTime(isoDate: string, hhmm: "00:00" | "23:59"): Date {
  const [h, m] = hhmm.split(":").map((n) => parseInt(n, 10));
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCHours(h, m, 0, 0);
  return d;
}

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

function collapseConsecutiveSameScrapedPorts(ports: PortCall[]): PortCall[] {
  const nonSea = ports
    .map((p) => ({ ...p, port: normalizeScrapedPortLabel(p.port) }))
    .filter((p) => !p.isSeaDay && !isNarrativePortLabel(p.port));
  if (nonSea.length <= 1) return nonSea;
  const result: PortCall[] = [];
  let current: PortCall = { ...nonSea[0] };
  for (let i = 1; i < nonSea.length; i++) {
    const next = nonSea[i];
    if (next.port === current.port) {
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

function scrapedEmbarkLeg(ports: PortCall[]): PortCall | undefined {
  return collapseConsecutiveSameScrapedPorts(ports).find((x) => !x.isSeaDay);
}

function scrapedDebarkLeg(ports: PortCall[]): PortCall | undefined {
  return [...collapseConsecutiveSameScrapedPorts(ports)].reverse().find((x) => !x.isSeaDay);
}

function scrapedEmbarkPort(ports: PortCall[], fallback?: string): string {
  return (scrapedEmbarkLeg(ports)?.port || fallback || "").trim();
}

function scrapedDebarkPort(ports: PortCall[], fallback?: string): string {
  return (scrapedDebarkLeg(ports)?.port || fallback || "").trim();
}

function buildNewSailingCreates(
  lineId: string,
  newSailings: NewSailing[],
  externalIdPrefixByShip: Map<string, string>,
  existingExternalIds: Set<string>,
  shipFilter?: string
): NewSailingCreateUpdate[] {
  const updates: NewSailingCreateUpdate[] = [];
  const allocatedExternalIds = new Set<string>();

  for (const ns of newSailings) {
    const s = ns.sailing;
    if (shipFilter && s.shipName.toLowerCase() !== shipFilter.toLowerCase()) {
      continue;
    }

    if (
      lineId === "lindblad" &&
      s.externalID?.trim() &&
      existingExternalIds.has(s.externalID.trim())
    ) {
      continue;
    }

    let nonSeaPorts = s.ports
      .map((p) => ({ ...p, port: normalizeScrapedPortLabel(p.port) }))
      .filter((p) => !p.isSeaDay && !isNarrativePortLabel(p.port));

    if (lineId === "lindblad" && nonSeaPorts.length === 0) {
      const only = (s.departurePort || "").trim();
      if (only) {
        nonSeaPorts = [{ day: 1, port: only, isSeaDay: false }];
      }
    }

    if (nonSeaPorts.length === 0) continue;

    if (lineId === "lindblad") {
      const embarkPort = scrapedEmbarkPort(s.ports, s.departurePort || nonSeaPorts[0]!.port);
      const debarkPort = scrapedDebarkPort(
        s.ports,
        nonSeaPorts[nonSeaPorts.length - 1]?.port
      );
      const startDateTime = literalUtcDateTime(s.departureDate, "00:00");
      const endDateTime = literalUtcDateTime(s.returnDate, "23:59");
      const ports = collapseConsecutiveSamePortRows(
        nonSeaPorts.map((p) => ({
          title: p.port,
          startDateTime: null as Date | null,
          endDateTime: null as Date | null,
        }))
      );
      const startLocation = embarkPort || nonSeaPorts[0]!.port;
      const endLocation =
        debarkPort ||
        nonSeaPorts[nonSeaPorts.length - 1]?.port ||
        startLocation;

      let externalID: string;
      if (s.externalID?.trim()) {
        externalID = allocateExternalId(
          s.externalID.trim(),
          allocatedExternalIds,
          existingExternalIds
        );
      } else {
        const shipKey = s.shipName.toLowerCase().trim();
        const prefix =
          externalIdPrefixByShip.get(shipKey) ?? fallbackShipPrefix(s.shipName);
        const baseExternalID = `${prefix}${yymmdd(s.departureDate)}`;
        externalID = allocateExternalId(
          baseExternalID,
          allocatedExternalIds,
          existingExternalIds
        );
      }

      updates.push({
        shipName: s.shipName,
        departureDate: s.departureDate,
        title: s.itineraryName,
        startDateTime,
        endDateTime,
        startLocation,
        endLocation,
        externalID,
        ports,
        description:
          `[${s.shipName}] ${s.departureDate}: create Topic "${s.itineraryName}" (externalID=${externalID}) with ${ports.length} port call(s) [Lindblad: UTC date-only, null port times]`,
      });
      continue;
    }

    const embarkLeg = scrapedEmbarkLeg(s.ports);
    const debarkLeg = scrapedDebarkLeg(s.ports);
    const embarkPort = scrapedEmbarkPort(s.ports, s.departurePort || nonSeaPorts[0].port);
    const debarkPort = scrapedDebarkPort(
      s.ports,
      nonSeaPorts[nonSeaPorts.length - 1]?.port
    );
    const departureTz = portTimezone(embarkPort || nonSeaPorts[0].port);

    const startTime = embarkLeg?.departure || "00:00";
    const startDate = embarkLeg?.date || s.departureDate;
    const startDateTime = embarkLeg?.departure
      ? localToUtcDateTime(startDate, startTime, departureTz)
      : literalUtcDateTime(startDate, "00:00");

    const endTime = debarkLeg?.arrival || "23:59";
    const endDate = debarkLeg?.date || s.returnDate;
    const endTz = portTimezone(debarkPort || embarkPort);
    const endDateTime = debarkLeg?.arrival
      ? localToUtcDateTime(endDate, endTime, endTz)
      : literalUtcDateTime(endDate, "23:59");

    const rawPorts = nonSeaPorts.map((p, idx, arr) => {
      const date = p.date ?? s.departureDate;

      let startDateTime: Date | null = null;
      let endDateTime: Date | null = null;

      const isDepartureDay = p.day === 1 && !p.arrival && !!p.departure;
      const isReturnDay = idx === arr.length - 1 && !!p.arrival && !p.departure;

      if (isDepartureDay) {
        if (p.departure) {
          const tz = portTimezone(p.port);
          // DB convention: first-port departure is stored in endDateTime.
          endDateTime = localToUtcDateTime(date, p.departure, tz);
        }
      } else if (isReturnDay) {
        if (p.arrival) {
          const tz = portTimezone(p.port);
          startDateTime = localToUtcDateTime(date, p.arrival, tz);
        }
      } else {
        if (p.arrival) {
          const tz = portTimezone(p.port);
          startDateTime = localToUtcDateTime(date, p.arrival, tz);
        }
        if (p.departure) {
          const tz = portTimezone(p.port);
          endDateTime = localToUtcDateTime(date, p.departure, tz);
        }
      }

      return {
        title: p.port,
        startDateTime,
        endDateTime,
      };
    });
    const ports = collapseConsecutiveSamePortRows(rawPorts);

    const shipKey = s.shipName.toLowerCase().trim();
    const prefix =
      externalIdPrefixByShip.get(shipKey) ?? fallbackShipPrefix(s.shipName);
    const baseExternalID = `${prefix}${yymmdd(s.departureDate)}`;
    const externalID = allocateExternalId(
      baseExternalID,
      allocatedExternalIds,
      existingExternalIds
    );
    const locationPorts = nonSeaPorts.filter((p) => !isNarrativePortLabel(p.port));
    const startLocation =
      embarkPort || locationPorts[0]?.port || nonSeaPorts[0].port;
    const endLocation =
      debarkPort ||
      locationPorts[locationPorts.length - 1]?.port ||
      nonSeaPorts[nonSeaPorts.length - 1].port;

    updates.push({
      shipName: s.shipName,
      departureDate: s.departureDate,
      title: s.itineraryName,
      startDateTime,
      endDateTime,
      startLocation,
      endLocation,
      externalID,
      ports,
      description:
        `[${s.shipName}] ${s.departureDate}: create Topic "${s.itineraryName}" (externalID=${externalID}) with ${ports.length} port call(s)`,
    });
  }

  return updates;
}

/**
 * Collapse consecutive rows for the same port into one DB row.
 *
 * Example:
 *   Day3 Bermuda (start only) + Day4 Bermuda (empty) + Day5 Bermuda (end only)
 * becomes one row: Bermuda (start + end).
 */
function collapseConsecutiveSamePortRows(
  ports: Array<{ title: string; startDateTime: Date | null; endDateTime: Date | null }>
): Array<{ title: string; startDateTime: Date | null; endDateTime: Date | null }> {
  if (ports.length <= 1) return ports;

  const result: Array<{ title: string; startDateTime: Date | null; endDateTime: Date | null }> = [];

  let current = { ...ports[0] };
  for (let i = 1; i < ports.length; i++) {
    const next = ports[i];

    const currentHasTime = !!current.startDateTime || !!current.endDateTime;
    const nextHasTime = !!next.startDateTime || !!next.endDateTime;
    // Only collapse same-port runs when at least one row carries a time signal.
    // If both rows are untimed (common land/tour labels), keep both entries.
    if (next.title === current.title && (currentHasTime || nextHasTime)) {
      // Keep earliest non-null start within the run.
      if (
        next.startDateTime &&
        (!current.startDateTime || next.startDateTime.getTime() < current.startDateTime.getTime())
      ) {
        current.startDateTime = next.startDateTime;
      }
      // Keep latest non-null end within the run.
      if (
        next.endDateTime &&
        (!current.endDateTime || next.endDateTime.getTime() > current.endDateTime.getTime())
      ) {
        current.endDateTime = next.endDateTime;
      }
      continue;
    }

    result.push(current);
    current = { ...next };
  }

  result.push(current);
  return result;
}

function buildRemovedSailingDeletes(
  removedSailings: RemovedSailing[],
  shipFilter?: string
): RemovedSailingDeleteUpdate[] {
  const updates: RemovedSailingDeleteUpdate[] = [];

  for (const rs of removedSailings) {
    if (shipFilter && rs.shipName.toLowerCase() !== shipFilter.toLowerCase()) {
      continue;
    }

    updates.push({
      idTopic: rs.dbSailing.idTopic,
      shipName: rs.shipName,
      departureDate: rs.departureDate,
      description:
        `[${rs.shipName}] ${rs.departureDate} (Topic ${rs.dbSailing.idTopic}): delete obsolete itinerary`,
    });
  }

  return updates;
}

/**
 * Extract sailing title updates from changed sailings.
 *
 * For each changed sailing with an `itineraryName` field diff, sets
 * Topic.title directly to the scraped itinerary name.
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

    const newItineraryName = (itineraryDiff.scrapedValue as string).trim();
    const newTitle = newItineraryName;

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

