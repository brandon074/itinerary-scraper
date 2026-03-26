import type { CruiseLineConfig } from "../types";

export const mscConfig: CruiseLineConfig = {
  id: "msc",
  displayName: "MSC Cruises",
  fleetPath: "/cruise-lines/MSC-Cruises-13",
  shipLinkPrefix: "MSC-",
  shipSlugPattern: /\/ships\/(MSC-[\w-]+-\d+)/,
  // null because CruiseMapper sometimes uses short names (e.g. "Lirica"
  // instead of "MSC Lirica") in body text links
  shipNamePrefix: null,
  // Ensure short names like "Lirica" display as "MSC Lirica"
  shipDisplayPrefix: "MSC ",
  // Exclude Explora Journeys ships (MSC's luxury sub-brand, separate line)
  shipNameExclusions: ["Explora"],
  formerHeadingPattern: /former\s+msc/i,
  // Ships not yet in service (marked inactive so they're skipped)
  knownRetiredNames: new Set([
    "msc world asia",     // delivery Nov 2026, enters service Dec 2026
    "msc world atlantic", // delivery ~Feb 2027
  ]),
  knownPorts: {},
  shipNameAliases: {},
  itineraryNameOverride: null,
  additionalShips: [
    // MSC Splendida is not linked from the MSC fleet page
    {
      name: "MSC Splendida",
      slug: "MSC-Splendida-675",
      url: "/ships/MSC-Splendida-675",
    },
  ],
  outputFilename: "msc-sailings.json",
};
