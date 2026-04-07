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
 * PHP parity for `TopicEntity`: cruise ship rows used `defaultTheme` (e.g. 501) and a
 * non-zero `type` (TOPIC_ENTITY_TYPE_CRUISE). Set env when applying to a DB that matches
 * the old Excel sync:
 *   LINDBLAD_SHIP_ENTITY_TYPE=<int>   (required to use theme-aware ship entities)
 *   LINDBLAD_SHIP_DEFAULT_THEME=501   (optional, default 501)
 *
 * When `LINDBLAD_SHIP_ENTITY_TYPE` is unset, apply uses generic type-0 ships like other lines.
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
