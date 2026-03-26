# Cruise Scraper

Scrapes cruise line sailing schedules and itineraries from [CruiseMapper.com](https://www.cruisemapper.com), then compares and syncs them against a MySQL database.

## Supported Cruise Lines

| Line | ID | Ships |
|------|----|-------|
| Carnival Cruise Line | `carnival` | Full fleet |
| Norwegian Cruise Line | `ncl` | Full fleet |
| MSC Cruises | `msc` | Full fleet |
| Lindblad Expeditions | `lindblad` | National Geographic fleet |

## Setup

```bash
npm install
```

## Usage

### Scrape

Fetches the latest sailing data from CruiseMapper and saves to `<line>-sailings.json`:

```bash
npm run scrape:ncl
npm run scrape:carnival
npm run scrape:msc
npm run scrape:lindblad
```

### Diff

Compares scraped data against the MySQL database and prints changes:

```bash
AWS_PROFILE=525308443856_AdministratorAccess npm run diff:ncl
AWS_PROFILE=525308443856_AdministratorAccess npm run diff:carnival
AWS_PROFILE=525308443856_AdministratorAccess npm run diff:msc
AWS_PROFILE=525308443856_AdministratorAccess npm run diff:lindblad
```

### Apply

Writes detected changes (times, port names, sailing titles) back to the database:

```bash
AWS_PROFILE=525308443856_AdministratorAccess npm run apply:ncl
AWS_PROFILE=525308443856_AdministratorAccess npm run apply:carnival
AWS_PROFILE=525308443856_AdministratorAccess npm run apply:msc
AWS_PROFILE=525308443856_AdministratorAccess npm run apply:lindblad
```

### Typical Workflow

```bash
# 1. Scrape latest data
npm run scrape:ncl

# 2. Review changes against dev DB
AWS_PROFILE=525308443856_AdministratorAccess npm run diff:ncl

# 3. Apply changes to dev DB
AWS_PROFILE=525308443856_AdministratorAccess npm run apply:ncl

# 4. Verify clean (no remaining diffs)
AWS_PROFILE=525308443856_AdministratorAccess npm run diff:ncl
```

## CLI Options

```
--line <name>         Cruise line to scrape (required): carnival, ncl, msc, lindblad
--days <n>            Number of days to look ahead (default: 60)
--ship <name>         Filter to a single ship (e.g. "Norwegian Aqua")
--diff                Compare scraped data against MySQL database
--apply               Write detected changes back to the database
--prod                Use prod database (default: dev)
--from-file <path>    Load scraped data from JSON file instead of live scrape
--json                Output diff report as JSON
--no-color            Disable colored console output
```

Pass extra flags through npm scripts with `--`:

```bash
# Filter to a single ship
AWS_PROFILE=525308443856_AdministratorAccess npm run diff:ncl -- --ship "Norwegian Aqua"

# Target prod database
AWS_PROFILE=525308443856_AdministratorAccess npm run apply:ncl -- --prod

# Custom look-ahead window
npm run scrape:carnival -- --days 90
```

## Database Credentials

Credentials are resolved in order:

1. **AWS Secrets Manager** — secret: `{env}/mysql/{lineId}` (default env: `dev`, use `--prod` for `prod`)
2. **Per-line env vars** — e.g. `DB_HOST_CARNIVAL`, `DB_NAME_NCL`
3. **Shared env vars** — e.g. `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`

AWS credentials use the standard SDK chain (env vars, profile, IAM role).

## Debugging

```bash
LOG_LEVEL=debug npm run scrape:ncl
```

## Project Structure

```
src/
  index.ts           CLI entry point and argument parsing
  scraper.ts         Core scraping logic (CruiseMapper HTML parsing)
  types.ts           Shared types (Sailing, PortCall, etc.)
  lines/             Per-cruise-line configuration
    carnival.ts
    ncl.ts
    msc.ts
    lindblad.ts
  diff/              DB comparison and sync pipeline
    index.ts         Orchestrates diff + apply workflow
    compare.ts       Compares scraped vs DB sailings
    db.ts            MySQL queries and update execution
    report.ts        Console/JSON diff output formatting
    timezones.ts     Port name → timezone mapping
    utcToLocal.ts    UTC ↔ local time conversion helpers
    types.ts         Diff/apply type definitions
```
