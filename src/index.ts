import * as fs from "fs";
import * as path from "path";
import { scrapeAll } from "./scraper";
import { getCruiseLineConfig, VALID_LINE_IDS } from "./lines";
import { runDiff } from "./diff";
import { resolveDbConfig } from "./diff/db";
import { runTopicBookOptions } from "./topic-book-options";

interface ParsedArgs {
  lineId: string;
  days: number;
  diff: boolean;
  env: string;
  fromFile?: string;
  json: boolean;
  noColor: boolean;
  outFile?: string;
  /** Scrape mode only: write JSON to this path instead of config.outputFilename */
  scrapeOutput?: string;
  apply: boolean;
  ship?: string;
  /** Sync TopicBookOptions / CompositeStyle after diff (NCL; requires SKU env — see nclProfile.ts) */
  topicBookOptions: boolean;
}

function defaultDaysUntilYearEnd(): number {
  const now = new Date();
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);

  const endOfYear = new Date(start.getFullYear(), 11, 31);
  const msPerDay = 24 * 60 * 60 * 1000;
  const diffDays = Math.floor((endOfYear.getTime() - start.getTime()) / msPerDay);

  // Keep existing "days look-ahead" behavior while ensuring at least 1 day.
  return Math.max(1, diffDays);
}

function printUsage(): void {
  console.error(
    `Usage: cruise-scraper --line <${VALID_LINE_IDS.join("|")}> [options]`
  );
  console.error(`\nScrape options:`);
  console.error(`  --line <name>         Cruise line to scrape (required)`);
  console.error(`  --days <n>            Number of days to look ahead (default: until year-end)`);
  console.error(`  --ship <name>         Only scrape a single ship (e.g. "Norwegian Aqua")`);
  console.error(`  --scrape-output <path>  Save scrape JSON to this file (default: <line>-sailings.json)`);
  console.error(`\nDiff options:`);
  console.error(`  --diff                Compare scraped data against MySQL database`);
  console.error(`  --prod                Use prod database (default: dev)`);
  console.error(`  --from-file <path>    Load scraped data from JSON file instead of live scrape`);
  console.error(`  --json                Output diff report as JSON`);
  console.error(`  --no-color            Disable colored console output`);
  console.error(`  --out-file, --output <path>  Write diff report to a file (plain text; use with --json for .json)`);
  console.error(`\nApply options (use with --diff):`);
  console.error(`  --apply               Write detected time changes back to the database`);
  console.error(`  --topic-book-options  After diff/apply, sync book composite styles & TopicBookOptions (NCL; or alone without --diff)`);
  console.error(`\nDB credentials for --diff (checked in order):`);
  console.error(`  1. AWS Secrets Manager   secret: {env}/mysql/{lineId}`);
  console.error(`     Default: dev/mysql/{lineId}  (use --prod for prod/mysql/{lineId})`);
  console.error(`  2. Per-line env vars     e.g. DB_HOST_CARNIVAL, DB_NAME_CARNIVAL`);
  console.error(`  3. Shared env vars       e.g. DB_HOST, DB_NAME`);
  console.error(``);
  console.error(`  AWS config:`);
  console.error(`    AWS_SECRET_PREFIX      Override secret prefix (overrides --prod flag)`);
  console.error(`    AWS_REGION             AWS region (default: "us-east-1")`);
  console.error(`    AWS credentials        Via standard AWS SDK chain (env, profile, IAM role)`);
  console.error(``);
  console.error(`  Env var fallback:`);
  console.error(`    Shared defaults          Per-line override (example)`);
  console.error(`    ──────────────────────   ────────────────────────────`);
  console.error(`    DB_HOST  (127.0.0.1)     DB_HOST_CARNIVAL, DB_HOST_NCL, ...`);
  console.error(`    DB_PORT  (3306)          DB_PORT_CARNIVAL, DB_PORT_NCL, ...`);
  console.error(`    DB_USER  (root)          DB_USER_CARNIVAL, DB_USER_NCL, ...`);
  console.error(`    DB_PASSWORD              DB_PASSWORD_CARNIVAL, DB_PASSWORD_NCL, ...`);
  console.error(`    DB_NAME                  DB_NAME_CARNIVAL, DB_NAME_NCL, ...`);
  console.error(`\nExamples:`);
  console.error(`  npx ts-node src/index.ts --line carnival`);
  console.error(`  npx ts-node src/index.ts --line carnival --diff --days 60`);
  console.error(`  npx ts-node src/index.ts --line carnival --diff --prod`);
  console.error(`  npx ts-node src/index.ts --line ncl --diff --from-file ncl-sailings.json`);
  console.error(`  npx ts-node src/index.ts --line msc --diff --json`);
  console.error(`  npx ts-node src/index.ts --line ncl --diff --from-file ncl-sailings.json --out-file ncl-diff.txt`);
  console.error(
    `  npx ts-node src/index.ts --line lindblad --diff --from-file lindblad-sailings.json --apply`
  );
}

function parseArgs(): ParsedArgs {
  const args = process.argv.slice(2);
  let lineId = "";
  let days = defaultDaysUntilYearEnd();
  let diff = false;
  let env = "dev";
  let fromFile: string | undefined;
  let json = false;
  let noColor = false;
  let outFile: string | undefined;
  let scrapeOutput: string | undefined;
  let apply = false;
  let ship: string | undefined;
  let topicBookOptions = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--line" && args[i + 1]) {
      lineId = args[i + 1].toLowerCase();
      i++;
    } else if (args[i] === "--days" && args[i + 1]) {
      days = parseInt(args[i + 1], 10);
      i++;
    } else if (args[i] === "--diff") {
      diff = true;
    } else if (args[i] === "--prod") {
      env = "prod";
    } else if (args[i] === "--from-file" && args[i + 1]) {
      fromFile = args[i + 1];
      i++;
    } else if (args[i] === "--json") {
      json = true;
    } else if (args[i] === "--no-color") {
      noColor = true;
    } else if (
      (args[i] === "--out-file" || args[i] === "--output") &&
      args[i + 1]
    ) {
      outFile = args[i + 1];
      i++;
    } else if (args[i] === "--apply") {
      apply = true;
    } else if (args[i] === "--topic-book-options") {
      topicBookOptions = true;
    } else if (args[i] === "--ship" && args[i + 1]) {
      ship = args[i + 1];
      i++;
    } else if (args[i] === "--scrape-output" && args[i + 1]) {
      scrapeOutput = args[i + 1];
      i++;
    } else if (!args[i].startsWith("--")) {
      // Legacy: treat bare positional arg as days (backward compat)
      const parsed = parseInt(args[i], 10);
      if (!isNaN(parsed)) days = parsed;
    }
  }

  if (!lineId) {
    console.error("Error: --line parameter is required.\n");
    printUsage();
    process.exit(1);
  }

  if (!VALID_LINE_IDS.includes(lineId)) {
    console.error(`Error: Unknown cruise line "${lineId}".`);
    console.error(`Valid options: ${VALID_LINE_IDS.join(", ")}\n`);
    printUsage();
    process.exit(1);
  }

  if (isNaN(days) || days < 1 || days > 365) {
    console.error("Error: --days must be between 1 and 365.\n");
    printUsage();
    process.exit(1);
  }

  // --from-file implies --diff
  if (fromFile) diff = true;
  // --apply implies --diff
  if (apply) diff = true;

  return {
    lineId,
    days,
    diff,
    env,
    fromFile,
    json,
    noColor,
    outFile,
    scrapeOutput,
    apply,
    ship,
    topicBookOptions,
  };
}

async function main(): Promise<void> {
  const {
    lineId,
    days,
    diff,
    env,
    fromFile,
    json,
    noColor,
    outFile,
    scrapeOutput,
    apply,
    ship,
    topicBookOptions,
  } = parseArgs();
  const config = getCruiseLineConfig(lineId);

  // Topic book options only (no scrape / diff report)
  if (topicBookOptions && !diff) {
    const dbConfig = await resolveDbConfig(lineId, env);
    console.log(
      `Connecting for topic book options: "${dbConfig.database}" at ${dbConfig.host}:${dbConfig.port} (${env})`
    );
    await runTopicBookOptions({
      dbConfig,
      lineId,
      dbEnv: env,
      shipFilter: ship,
    });
    return;
  }

  // ── Diff mode ──
  if (diff) {
    await runDiff({
      lineId,
      config,
      days,
      env,
      fromFile,
      jsonOutput: json,
      noColor,
      outFile,
      apply,
      applyShipFilter: ship,
      topicBookOptions,
    });
    return;
  }

  // ── Scrape mode (default) ──
  console.log(`\n${config.displayName} Sailing Scraper`);
  console.log(`${"=".repeat(config.displayName.length + 16)}`);
  console.log(`Searching for sailings in the next ${days} days...\n`);

  const result = await scrapeAll(config, days, ship);

  // Print summary table to console
  console.log(`\nResults Summary`);
  console.log(`---------------`);
  console.log(`Cruise line:     ${result.cruiseLine}`);
  console.log(`Scraped at:      ${result.scrapedAt}`);
  console.log(`Date window:     ${result.windowStart} to ${result.windowEnd}`);
  console.log(`Total sailings:  ${result.totalSailings}`);
  console.log(`Ships with data: ${result.ships.length}`);
  console.log();

  if (result.sailings.length > 0) {
    // Group sailings by ship
    const byShip = new Map<string, typeof result.sailings>();
    for (const sailing of result.sailings) {
      const existing = byShip.get(sailing.shipName) ?? [];
      existing.push(sailing);
      byShip.set(sailing.shipName, existing);
    }

    for (const [shipName, shipSailings] of byShip) {
      console.log(`\n${shipName} (${shipSailings.length} sailings)`);
      console.log("\u2500".repeat(60));

      for (const s of shipSailings) {
        const price = s.priceFrom ? `  from $${s.priceFrom}` : "";
        console.log(
          `  ${s.departureDate}  ${s.duration}d  ${s.departurePort} \u2192 ${s.itineraryName}${price}`
        );
        if (s.ports.length > 0) {
          for (const p of s.ports) {
            const date = p.date ?? "";
            if (p.isSeaDay) {
              console.log(`      ${date}  \ud83c\udf0a At Sea`);
              continue;
            }
            let time = "";
            if (p.arrival && p.departure) {
              time = `${p.arrival}-${p.departure}`;
            } else if (p.departure) {
              time = `dep ${p.departure}`;
            } else if (p.arrival) {
              time = `arr ${p.arrival}`;
            }
            const timeStr = time ? `  ${time}` : "";
            console.log(`      ${date}${timeStr}  ${p.port}`);
          }
        }
      }
    }
  } else {
    console.log("No sailings found in the specified date window.");
    console.log(
      "This may be because the source website structure has changed."
    );
    console.log(
      "Try running with LOG_LEVEL=debug to see detailed scraping output."
    );
  }

  // Save full results to JSON
  const scrapeJsonPath = scrapeOutput
    ? path.resolve(process.cwd(), scrapeOutput)
    : path.join(process.cwd(), config.outputFilename);
  fs.writeFileSync(scrapeJsonPath, JSON.stringify(result, null, 2));
  console.log(`\nFull results saved to: ${scrapeJsonPath}`);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
