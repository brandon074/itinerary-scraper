import type { CruiseLineConfig } from "../types";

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
