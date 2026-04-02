import type { PortCall, Sailing } from "../types";

// ─── DB record types ────────────────────────────────────────────────

/** A ship record loaded from TopicEntity (type = 0). */
export interface DbShip {
  id: number;
  title: string; // e.g. "Carnival Breeze"
  enabled: number; // 1 = active
}

/** A sailing record loaded from Topic (master records only, idSourceTopic IS NULL). */
export interface DbSailing {
  idTopic: number;
  idTopicEntity: number; // FK → TopicEntity.id
  title: string; // e.g. "6-day Eastern Caribbean from Miami, FL"
  startDateTime: Date; // departure datetime
  endDateTime: Date; // return datetime
  region: string | null;
  startLocation: string; // departure port
  endLocation: string; // return port
  externalID: string | null;
  portCalls: DbPortCall[];
}

/** A port call record loaded from TopicItem (datetimes may both be NULL for land legs). */
export interface DbPortCall {
  idTopicItem: number;
  idTopic: number;
  title: string; // port name or '"Fun Day" at Sea'
  startDateTime: Date | null; // arrival
  endDateTime: Date | null; // departure
}

// ─── DB connection config ───────────────────────────────────────────

export interface DbConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

// ─── Apply (DB update) types ────────────────────────────────────────

/** Describes a single sailing time update to be written back to the DB (Topic table). */
export interface SailingTimeUpdate {
  idTopic: number;
  shipName: string;
  departureDate: string;
  startDateTime?: Date; // new departure UTC datetime
  endDateTime?: Date;   // new return UTC datetime
  startLocation?: string; // embark port
  endLocation?: string; // debark port
  /** Human-readable description for logging. */
  description: string;
}

/** Describes a single port call time update to be written back to the DB (TopicItem table). */
export interface PortCallTimeUpdate {
  idTopicItem: number;
  idTopic: number;
  shipName: string;
  departureDate: string;
  portName: string;
  startDateTime?: Date | null; // new arrival UTC datetime (or departure time for day-1 port); null = clear to NULL
  endDateTime?: Date | null;   // new departure UTC datetime; null = clear to NULL
  /** Human-readable description for logging. */
  description: string;
}

/** Describes a port call name update to be written back to the DB (TopicItem.title). */
export interface PortCallNameUpdate {
  idTopicItem: number;
  idTopic: number;
  shipName: string;
  departureDate: string;
  oldName: string;   // current DB title
  newName: string;   // new name to write
  /** Human-readable description for logging. */
  description: string;
}

/** A full TopicItem rebuild payload for one matched sailing (Topic). */
export interface PortCallReplacementUpdate {
  idTopic: number;
  shipName: string;
  departureDate: string;
  ports: Array<{
    title: string;
    startDateTime: Date | null;
    endDateTime: Date | null;
  }>;
  /** Human-readable description for logging. */
  description: string;
}

/** Create a brand-new sailing Topic (plus TopicItems) from a scraped sailing. */
export interface NewSailingCreateUpdate {
  shipName: string;
  departureDate: string;
  title: string;
  startDateTime: Date;
  endDateTime: Date;
  startLocation: string;
  endLocation: string;
  externalID?: string | null;
  ports: Array<{
    title: string;
    startDateTime: Date | null;
    endDateTime: Date | null;
  }>;
  /** Human-readable description for logging. */
  description: string;
}

/** Delete an obsolete sailing Topic and its dependent rows. */
export interface RemovedSailingDeleteUpdate {
  idTopic: number;
  shipName: string;
  departureDate: string;
  description: string;
}

/** Describes a sailing title update to be written back to the DB (Topic.title). */
export interface SailingTitleUpdate {
  idTopic: number;
  shipName: string;
  departureDate: string;
  oldTitle: string;  // current DB title
  newTitle: string;  // reconstructed title with updated itinerary name
  /** Human-readable description for logging. */
  description: string;
}

// ─── Diff result types ──────────────────────────────────────────────

/** A single field-level difference between DB and scraped values. */
export interface FieldDiff {
  field: string;
  dbValue: string | number | null;
  scrapedValue: string | number | null;
}

/** A port call difference within a sailing. */
export interface PortCallDiff {
  type: "added" | "removed" | "changed";
  /** Human-readable identifier (day number + port name). */
  portIdentifier: string;
  /** For 'changed' type, the specific field diffs. */
  fieldDiffs?: FieldDiff[];
  /** For 'added', the scraped port call. */
  scrapedPort?: PortCall;
  /** For 'removed', the DB port call. */
  dbPort?: DbPortCall;
}

/** A sailing that exists in both DB and scrape but has differences. */
export interface ChangedSailing {
  shipName: string;
  departureDate: string; // "YYYY-MM-DD"
  dbSailing: DbSailing;
  scrapedSailing: Sailing;
  fieldDiffs: FieldDiff[];
  portCallDiffs: PortCallDiff[];
  /**
   * `fuzzy_departure` when the DB row was found via ±1 day on embark date only
   * (harder to trust; compare ship / dates / ports explicitly).
   */
  keyMatch?: "exact" | "fuzzy_departure";
}

/** A sailing found in the scrape but not in the DB. */
export interface NewSailing {
  shipName: string;
  departureDate: string;
  sailing: Sailing;
  reason?: string;
}

/** A sailing found in the DB but not in the scrape window. */
export interface RemovedSailing {
  shipName: string;
  departureDate: string;
  dbSailing: DbSailing;
}

/** A ship found in the scrape but not in the DB. */
export interface NewShip {
  shipName: string;
}

/** Complete diff result. */
export interface DiffResult {
  cruiseLine: string;
  diffedAt: string; // ISO timestamp
  scrapeWindowStart: string; // "YYYY-MM-DD"
  scrapeWindowEnd: string; // "YYYY-MM-DD"
  summary: {
    totalDbSailingsInWindow: number;
    totalScrapedSailings: number;
    newShips: number;
    newSailings: number;
    changedSailings: number;
    removedSailings: number;
    unchangedSailings: number;
  };
  newShips: NewShip[];
  newSailings: NewSailing[];
  changedSailings: ChangedSailing[];
  removedSailings: RemovedSailing[];
}
