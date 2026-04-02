import type {
  DiffResult,
  ChangedSailing,
  NewSailing,
  RemovedSailing,
  FieldDiff,
  PortCallDiff,
} from "./types";
import { portTimezone } from "./timezones";
import { utcToLocalDateStr } from "./utcToLocal";

// ─── ANSI color helpers ─────────────────────────────────────────────

let useColor = true;

const c = {
  green: (s: string) => (useColor ? `\x1b[32m${s}\x1b[0m` : s),
  red: (s: string) => (useColor ? `\x1b[31m${s}\x1b[0m` : s),
  yellow: (s: string) => (useColor ? `\x1b[33m${s}\x1b[0m` : s),
  cyan: (s: string) => (useColor ? `\x1b[36m${s}\x1b[0m` : s),
  bold: (s: string) => (useColor ? `\x1b[1m${s}\x1b[0m` : s),
  dim: (s: string) => (useColor ? `\x1b[2m${s}\x1b[0m` : s),
};

// ─── Formatters ─────────────────────────────────────────────────────

function sectionHeader(title: string, count: number): string {
  return `\n${c.bold(`=== ${title} (${count}) ===`)}`;
}

function formatFieldDiff(fd: FieldDiff, indent: string): string {
  const db = fd.dbValue ?? "(empty)";
  const scraped = fd.scrapedValue ?? "(empty)";
  const dbStr = String(db);
  const scrapedStr = String(scraped);
  const hasMultiline = dbStr.includes("\n") || scrapedStr.includes("\n");
  if (hasMultiline) {
    const blockIndent = indent + "  ";
    const indentBlock = (s: string) =>
      s
        .split("\n")
        .map((line) => `${blockIndent}${line}`)
        .join("\n");
    return [
      `${indent}${fd.field}:`,
      `${indent}  DB:`,
      c.red(indentBlock(dbStr)),
      `${indent}  Scrape:`,
      c.green(indentBlock(scrapedStr)),
    ].join("\n");
  }
  return `${indent}${fd.field}: ${c.red(dbStr)} ${c.dim("\u2192")} ${c.green(scrapedStr)}`;
}

function formatPortCallDiff(pcd: PortCallDiff, indent: string): string {
  const lines: string[] = [];
  switch (pcd.type) {
    case "added":
      lines.push(`${indent}${c.green("+")} ${pcd.portIdentifier}`);
      break;
    case "removed":
      lines.push(`${indent}${c.red("-")} ${pcd.portIdentifier}`);
      break;
    case "changed":
      lines.push(`${indent}${c.yellow("~")} ${pcd.portIdentifier}`);
      if (pcd.fieldDiffs) {
        for (const fd of pcd.fieldDiffs) {
          lines.push(formatFieldDiff(fd, indent + "    "));
        }
      }
      break;
  }
  return lines.join("\n");
}

function formatNewSailing(ns: NewSailing): string {
  const s = ns.sailing;
  const line = `  ${c.green("+")} ${s.shipName} | ${s.departureDate} → ${s.returnDate} | ${s.itineraryName}`;
  if (!ns.reason) return line;
  return `${line}\n    ${c.dim("why new:")} ${c.dim(ns.reason)}`;
}

function formatRemovedSailing(rs: RemovedSailing): string {
  const ds = rs.dbSailing;
  const tz = portTimezone(ds.startLocation || "");
  const dbReturnDate = utcToLocalDateStr(ds.endDateTime, tz);
  return `  ${c.red("-")} ${rs.shipName} | ${rs.departureDate} → ${dbReturnDate} | ${ds.title}`;
}

function formatChangedSailing(cs: ChangedSailing): string {
  const lines: string[] = [];
  const ret = cs.scrapedSailing.returnDate;
  lines.push(
    `  ${c.yellow("~")} ${cs.shipName} | ${cs.departureDate} → ${ret}`
  );

  if (cs.keyMatch === "fuzzy_departure") {
    lines.push(
      `    ${c.yellow("Warning:")} ${c.dim("DB row matched with ±1 day on embark date; confirm ship, dates, and ports.")}`
    );
  }

  if (cs.fieldDiffs.length > 0) {
    lines.push(`    ${c.dim("Field changes:")}`);
    for (const fd of cs.fieldDiffs) {
      lines.push(formatFieldDiff(fd, "      "));
    }
  }

  if (cs.portCallDiffs.length > 0) {
    lines.push(`    ${c.dim("Port call changes:")}`);
    for (const pcd of cs.portCallDiffs) {
      lines.push(formatPortCallDiff(pcd, "      "));
    }
  }

  return lines.join("\n");
}

// ─── Main report printer ────────────────────────────────────────────

export interface ReportOptions {
  color?: boolean;
}

/**
 * Build a human-readable diff report (for stdout or --out-file).
 */
export function formatDiffReport(
  result: DiffResult,
  options: ReportOptions = {}
): string {
  useColor = options.color !== false;

  const s = result.summary;
  const lines: string[] = [];

  lines.push(`\n${c.bold(`=== ${result.cruiseLine} Diff Report ===`)}`);
  lines.push(`Diffed at:          ${result.diffedAt}`);
  lines.push(
    `Scrape window:      ${result.scrapeWindowStart} to ${result.scrapeWindowEnd}`
  );
  lines.push(`DB sailings:        ${s.totalDbSailingsInWindow}`);
  lines.push(`Scraped sailings:   ${s.totalScrapedSailings}`);

  lines.push(`\n${c.bold("--- Summary ---")}`);
  lines.push(`  New ships:        ${s.newShips > 0 ? c.green(String(s.newShips)) : String(s.newShips)}`);
  lines.push(`  New sailings:     ${s.newSailings > 0 ? c.green(String(s.newSailings)) : String(s.newSailings)}`);
  lines.push(`  Changed sailings: ${s.changedSailings > 0 ? c.yellow(String(s.changedSailings)) : String(s.changedSailings)}`);
  lines.push(`  Removed sailings: ${s.removedSailings > 0 ? c.red(String(s.removedSailings)) : String(s.removedSailings)}`);
  lines.push(`  Unchanged:        ${s.unchangedSailings}`);

  if (result.newShips.length > 0) {
    lines.push(sectionHeader("NEW SHIPS", result.newShips.length));
    for (const ns of result.newShips) {
      lines.push(`  ${c.green("+")} ${ns.shipName}`);
    }
  }

  if (result.newSailings.length > 0) {
    lines.push(sectionHeader("NEW SAILINGS", result.newSailings.length));
    for (const ns of result.newSailings) {
      lines.push(formatNewSailing(ns));
    }
  }

  if (result.changedSailings.length > 0) {
    lines.push(sectionHeader("CHANGED SAILINGS", result.changedSailings.length));
    for (const cs of result.changedSailings) {
      lines.push(formatChangedSailing(cs));
    }
  }

  if (result.removedSailings.length > 0) {
    lines.push(sectionHeader("REMOVED SAILINGS", result.removedSailings.length));
    for (const rs of result.removedSailings) {
      lines.push(formatRemovedSailing(rs));
    }
  }

  if (
    result.newShips.length === 0 &&
    result.newSailings.length === 0 &&
    result.changedSailings.length === 0 &&
    result.removedSailings.length === 0
  ) {
    lines.push(`\n${c.green("No differences found. Database is in sync with scraped data.")}`);
  }

  lines.push("");
  return lines.join("\n");
}

/**
 * Print a human-readable diff report to stdout.
 */
export function printDiffReport(
  result: DiffResult,
  options: ReportOptions = {}
): void {
  console.log(formatDiffReport(result, options));
}
