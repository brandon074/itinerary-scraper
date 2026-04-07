import type { CruiseLineConfig } from "../types";

/**
 * expeditions.com “NG …” filter ships — Algolia `ships.name` / departure vessel strings
 * (full “National Geographic …” names, not UI abbreviations).
 */
export const lindbladExpeditionsTargetShipNames: readonly string[] = [
  "National Geographic Delfina",
  "National Geographic Endeavour II",
  "National Geographic Endurance",
  "National Geographic Explorer",
  "National Geographic Gemini",
  "National Geographic Islander II",
  "National Geographic Orion",
  "National Geographic Quest",
  "National Geographic Resolution",
  "National Geographic Sea Bird",
  "National Geographic Sea Lion",
  "National Geographic Venture",
];

/**
 * `Topic.externalID` = ship label + vendor departure id (Algolia `departureId`).
 * Match full TopicEntity titles from expeditions.com / Algolia.
 */
const LINDBLAD_EXTERNAL_ID_PREFIX_BY_SHIP_LOWER: Readonly<Record<string, string>> = {
  "national geographic delfina": "DE",
  "national geographic endeavour ii": "ENDE",
  "national geographic endurance": "ED",
  "national geographic explorer": "EX",
  "national geographic gemini": "GE",
  "national geographic islander ii": "IS",
  "national geographic orion": "OR",
  "national geographic quest": "QU",
  "national geographic resolution": "RE",
  "national geographic sea bird": "SB",
  "national geographic sea lion": "SL",
  "national geographic venture": "VE",
};

const LINDBLAD_EXTERNAL_PREFIXES_SORTED = [
  ...new Set(Object.values(LINDBLAD_EXTERNAL_ID_PREFIX_BY_SHIP_LOWER)),
].sort((a, b) => b.length - a.length);

export function lindbladExternalIdPrefixForShip(shipName: string): string | undefined {
  const key = shipName.toLowerCase().trim();
  const direct = LINDBLAD_EXTERNAL_ID_PREFIX_BY_SHIP_LOWER[key];
  if (direct) return direct;
  if (key === "national geographic endeavour 2") {
    return LINDBLAD_EXTERNAL_ID_PREFIX_BY_SHIP_LOWER["national geographic endeavour ii"];
  }
  if (key === "national geographic islander 2") {
    return LINDBLAD_EXTERNAL_ID_PREFIX_BY_SHIP_LOWER["national geographic islander ii"];
  }
  return undefined;
}

/** Remove a known Lindblad letter prefix so we can re-prefix for the correct ship. */
export function lindbladStripKnownExternalPrefix(id: string): string {
  const t = id.trim();
  if (!t) return t;
  const upper = t.toUpperCase();
  for (const p of LINDBLAD_EXTERNAL_PREFIXES_SORTED) {
    if (upper.startsWith(p)) return t.slice(p.length);
  }
  return t;
}

/** Prefix vendor `departureId` for DB `Topic.externalID`. Unknown ship → return trimmed vendor id only. */
export function lindbladPrefixedExternalId(
  shipName: string,
  vendorDepartureId: string
): string {
  const raw = vendorDepartureId.trim();
  if (!raw) return raw;
  const prefix = lindbladExternalIdPrefixForShip(shipName);
  if (!prefix) return raw;
  const body = lindbladStripKnownExternalPrefix(raw);
  return `${prefix}${body}`;
}

export const lindbladConfig: CruiseLineConfig = {
  id: "lindblad",
  displayName: "Lindblad Expeditions",
  fleetPath: "/cruise-lines/Lindblad-Expeditions-103",
  shipLinkPrefix: "National-Geographic-",
  shipSlugPattern: /\/ships\/(National-Geographic-[\w-]+-\d+)/,
  // Lindblad ships have varied display names; URL pattern is sufficient
  shipNamePrefix: null,
  shipDisplayPrefix: null,
  shipNameExclusions: [],
  formerHeadingPattern: /former\s+(?:lindblad|national\s+geographic)/i,
  knownRetiredNames: new Set([]),
  knownPorts: {},
  shipNameAliases: {
    "National Geographic Endeavour 2": "National Geographic Endeavour II",
    "National Geographic Islander 2": "National Geographic Islander II",
  },
  itineraryNameOverride: null,
  additionalShips: [],
  outputFilename: "lindblad-sailings.json",
};

/**
 * Legacy: cruise-ship `TopicEntity` type/theme for PHP-era DBs. Apply no longer passes this
 * for Lindblad (generic type-0 ship entity + no TopicItem rows on create).
 */
export function lindbladShipTopicEntityForSync():
  | { type: number; defaultTheme: number }
  | undefined {
  const raw = process.env.LINDBLAD_SHIP_ENTITY_TYPE;
  if (raw === undefined || raw === "") return undefined;
  const type = parseInt(raw, 10);
  if (!Number.isFinite(type)) return undefined;
  const theme = parseInt(process.env.LINDBLAD_SHIP_DEFAULT_THEME ?? "501", 10);
  return {
    type,
    defaultTheme: Number.isFinite(theme) ? theme : 501,
  };
}
