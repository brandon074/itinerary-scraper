import type { CruiseLineConfig } from "../types";

export const carnivalConfig: CruiseLineConfig = {
  id: "carnival",
  displayName: "Carnival Cruise Line",
  fleetPath: "/cruise-lines/Carnival-Cruise-Line-9",
  shipLinkPrefix: "Carnival-",
  shipSlugPattern: /\/ships\/(Carnival-[\w-]+-\d+)/,
  shipNamePrefix: "Carnival",
  shipDisplayPrefix: null,
  shipNameExclusions: ["(Australia)"],
  formerHeadingPattern: /former\s+carnival/i,
  knownRetiredNames: new Set([
    "carnival tropicale",
    "carnival festivale",
    "carnival ecstasy",
    "carnival sensation",
  ]),
  knownPorts: {
    // -- Caribbean --
    "eastern caribbean": [
      "Grand Turk Island, Turks and Caicos",
      "Amber Cove, Dominican Republic",
      "Nassau, Bahamas",
      "Celebration Key, Bahamas",
    ],
    "western caribbean": [
      "Cozumel, Mexico",
      "Costa Maya, Mexico",
      "Roatan, Honduras",
      "Celebration Key, Bahamas",
    ],
    "southern caribbean": [
      "Willemstad, Curacao",
      "Kralendijk, Bonaire",
      "Oranjestad, Aruba",
    ],
    "caribbean  panama": [
      "Grand Cayman, Cayman Islands",
      "Colon, Panama",
      "Cartagena, Colombia",
      "Cozumel, Mexico",
    ],
    // -- Bahamas --
    "the bahamas": [
      "Celebration Key, Bahamas",
      "Nassau, Bahamas",
      "Half Moon Cay, Bahamas",
      "Princess Cays, Bahamas",
    ],
    // -- Mexico / Pacific --
    "mexican riviera": [
      "Cabo San Lucas, Mexico",
      "Mazatlan, Mexico",
      "Puerto Vallarta, Mexico",
    ],
    "baja mexico": ["Ensenada, Mexico", "Catalina Island, California"],
    "hawaii": [
      "Honolulu, Oahu, Hawaii",
      "Kahului, Maui, Hawaii",
      "Nawiliwili, Kauai, Hawaii",
      "Hilo, Hawaii",
      "Ensenada, Mexico",
    ],
    // -- Bermuda / Canada --
    "bermuda": ["King's Wharf, Bermuda"],
    "canada": [
      "Portland, Maine",
      "Saint John, New Brunswick",
      "Halifax, Nova Scotia",
      "Sydney, Nova Scotia",
    ],
    // -- Transatlantic / Repositioning --
    "transatlantic": [
      "Ponta Delgada, Azores, Portugal",
      "Funchal, Madeira, Portugal",
      "Cadiz, Spain",
      "Malaga, Spain",
      "Alicante, Spain",
      "Barcelona, Spain",
    ],
    "repositioning": [
      "Ponta Delgada, Azores, Portugal",
      "Funchal, Madeira, Portugal",
      "Tenerife, Canary Islands, Spain",
    ],
    // -- Europe / Mediterranean --
    "mediterranean": [
      "Barcelona, Spain",
      "Marseille, France",
      "Civitavecchia (Rome), Italy",
      "Naples, Italy",
      "Dubrovnik, Croatia",
    ],
    // -- Australia / Pacific --
    "great barrier reef": [
      "Airlie Beach, Queensland, Australia",
      "Cairns, Queensland, Australia",
      "Willis Island, Coral Sea",
    ],
    "vanuatu  new caledonia": [
      "Port Vila, Vanuatu",
      "Noumea, New Caledonia",
      "Mystery Island, Vanuatu",
    ],
    "new zealand": [
      "Auckland, New Zealand",
      "Tauranga, New Zealand",
      "Napier, New Zealand",
      "Wellington, New Zealand",
      "Dunedin, New Zealand",
      "Fiordland, New Zealand",
    ],
    "tangalooma - moreton island": ["Moreton Island, Queensland, Australia"],
    "getaway": ["Moreton Island, Queensland, Australia"],
    "airlie beach": ["Airlie Beach, Queensland, Australia"],
    "fiji  south pacific": [
      "Suva, Fiji",
      "Lautoka, Fiji",
      "Dravuni Island, Fiji",
    ],
  },
  shipNameAliases: {
    "Carnival Destiny (now Sunshine)": "Carnival Sunshine",
    "Carnival Sunrise/Triumph": "Carnival Sunrise",
    "Carnival Mardi Gras": "Mardi Gras",
    "Carnival Radiance (fka Victory)": "Carnival Radiance",
  },
  itineraryNameOverride: null,
  additionalShips: [],
  outputFilename: "carnival-sailings.json",
};
