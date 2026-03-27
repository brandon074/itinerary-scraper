import type { CruiseLineConfig } from "../types";

export const nclConfig: CruiseLineConfig = {
  id: "ncl",
  displayName: "Norwegian Cruise Line",
  fleetPath: "/cruise-lines/Norwegian-Cruise-Line-10",
  shipLinkPrefix: "Norwegian-",
  shipSlugPattern: /\/ships\/(Norwegian-[\w-]+-\d+)/,
  // null to include "Pride of America" which doesn't start with "Norwegian"
  shipNamePrefix: null,
  shipDisplayPrefix: null,
  shipNameExclusions: [],
  formerHeadingPattern: /former\s+norwegian/i,
  knownRetiredNames: new Set([]),
  // AJAX per-sailing endpoint is the primary data source;
  // knownPorts can be populated later if needed for fallback
  knownPorts: {},
  shipNameAliases: {
    "NCL Aqua": "Norwegian Aqua",
    "NCL Aura": "Norwegian Aura",
    "NCL Bliss": "Norwegian Bliss",
    "NCL Breakaway": "Norwegian Breakaway",
    "NCL Dawn": "Norwegian Dawn",
    "NCL Encore": "Norwegian Encore",
    "NCL Epic": "Norwegian Epic",
    "NCL Escape": "Norwegian Escape",
    "NCL Gem": "Norwegian Gem",
    "NCL Getaway": "Norwegian Getaway",
    "NCL Jade": "Norwegian Jade",
    "NCL Jewel": "Norwegian Jewel",
    "NCL Joy": "Norwegian Joy",
    "NCL Luna": "Norwegian Luna",
    "NCL Pearl": "Norwegian Pearl",
    "NCL Prima": "Norwegian Prima",
    "NCL Sky": "Norwegian Sky",
    "NCL Spirit": "Norwegian Spirit",
    "NCL Star": "Norwegian Star",
    "NCL Sun": "Norwegian Sun",
    "NCL Viva": "Norwegian Viva",
  },
  // Official ncl.com data includes real itinerary titles (shortTitle).
  itineraryNameOverride: null,
  additionalShips: [],
  outputFilename: "ncl-sailings.json",
};
