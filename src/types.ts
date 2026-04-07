export interface CruiseLineConfig {
  /** CLI key for --line parameter, e.g. "carnival", "ncl" */
  id: string;

  /** Display name for logs and output, e.g. "Carnival Cruise Line" */
  displayName: string;

  /** CruiseMapper fleet page path, e.g. "/cruise-lines/Carnival-Cruise-Line-9" */
  fleetPath: string;

  /**
   * Ship link prefix pattern in href attributes on CruiseMapper.
   * Used in CSS selectors: a[href*='/ships/{shipLinkPrefix}']
   * e.g. "Carnival-" for Carnival, "Norwegian-" for NCL
   */
  shipLinkPrefix: string;

  /**
   * Regex to extract the ship slug from href.
   * Must have one capture group returning the slug.
   */
  shipSlugPattern: RegExp;

  /**
   * Required prefix for ship names to be included.
   * Set to null to skip the name prefix filter (useful for lines like
   * Lindblad or NCL where ships have varied prefixes).
   */
  shipNamePrefix: string | null;

  /**
   * Display prefix to prepend to ship names that lack it.
   * e.g. "MSC " ensures "Lirica" becomes "MSC Lirica".
   * Set to null to skip normalization.
   */
  shipDisplayPrefix: string | null;

  /** Substrings in ship names that cause exclusion (e.g. ["(Australia)"]). */
  shipNameExclusions: string[];

  /** Regex for the "Former {line} liners" heading to detect retired ships. */
  formerHeadingPattern: RegExp;

  /** Ship names known to be inactive — retired or not yet launched (lowercase). */
  knownRetiredNames: Set<string>;

  /**
   * Known ports database for template fallback.
   * Key: itinerary type key (lowercase). Value: port name list.
   * Can be empty for lines where AJAX is the primary data source.
   */
  knownPorts: Record<string, string[]>;

  /**
   * Additional ships to include that may not be linked from the fleet page.
   * Each entry needs name, slug, and url. These are always marked as active.
   */
  additionalShips: Array<{ name: string; slug: string; url: string }>;

  /**
   * Ship name aliases: CruiseMapper name → preferred display name.
   * Applied after all other name normalization.
   * e.g. { "Carnival Destiny (now Sunshine)": "Carnival Sunshine" }
   */
  shipNameAliases: Record<string, string>;

  /**
   * If set, overrides the scraped itinerary name with this fixed value.
   * e.g. "Cruise" makes all titles "7-Day Cruise from Miami, FL".
   * Set to null to use the scraped itinerary name (e.g. "Western Caribbean").
   */
  itineraryNameOverride: string | null;

  /** Output filename, e.g. "carnival-sailings.json" */
  outputFilename: string;
}

export interface Ship {
  name: string;
  slug: string;
  url: string;
  active: boolean;
}

export interface PortCall {
  day: number;
  date?: string; // ISO date "YYYY-MM-DD"
  port: string;
  arrival?: string; // "HH:MM" 24-hour
  departure?: string; // "HH:MM" 24-hour
  isSeaDay?: boolean; // true for days spent entirely at sea
}

export interface Sailing {
  shipName: string;
  departureDate: string;
  departureTime?: string; // "HH:MM" 24-hour, from first port call's departure
  returnDate: string;
  returnTime?: string;    // "HH:MM" 24-hour, from last port call's arrival
  duration: number;
  itineraryName: string;
  departurePort: string;
  ports: PortCall[];
  /** Seaware / vendor id for stable DB sync (e.g. Lindblad Algolia departureId → Topic.externalID). */
  externalID?: string;
  priceFrom?: number;
  currency?: string;
  url: string;
}

export interface ScrapeResult {
  cruiseLine: string;
  scrapedAt: string;
  windowStart: string;
  windowEnd: string;
  totalSailings: number;
  ships: string[];
  sailings: Sailing[];
  /** Line-specific diagnostics (e.g. NCL HTTP histogram / drop counts) for comparing runs */
  scrapeDiagnostics?: unknown;
}

/**
 * Maps an itinerary type key (e.g. "western caribbean") to a list of port names.
 */
export type ItineraryPortMap = Map<string, string[]>;
