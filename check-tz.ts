import { portTimezone } from "./src/diff/timezones";
import { localToUtcDateTime } from "./src/diff/utcToLocal";
import { utcToLocalTimeStr } from "./src/diff/utcToLocal";

// Check timezone resolution for scraped port names
const ports = [
  "Miami, Florida",
  "Puerto Plata-Amber Cove, Dominicana",
  "St Thomas Island USVI, Charlotte Amalie, US Virgin Islands",
  "Tortola Island BVI, Road Town, UK Virgin Islands",
  "Great Stirrup Cay, Bahamas NCL private island",
];

for (const p of ports) {
  const tz = portTimezone(p);
  console.log(`"${p}" -> ${tz}`);
}

// Check a specific conversion: Miami departure 16:00 on 2026-02-15
const utc = localToUtcDateTime("2026-02-15", "16:00", "America/New_York");
console.log("\nMiami 2026-02-15 16:00 ET -> UTC:", utc.toISOString());
console.log("Expected: 2026-02-15T21:00:00.000Z");

// Check Puerto Plata 07:00 on 2026-02-17 in America/Santo_Domingo (UTC-4)
const utc2 = localToUtcDateTime("2026-02-17", "07:00", "America/Santo_Domingo");
console.log("\nPuerto Plata 2026-02-17 07:00 AST -> UTC:", utc2.toISOString());
console.log("Expected: 2026-02-17T11:00:00.000Z");

// And verify: the diff code reads DB UTC and converts to local using dbPc.title timezone
// If DB has "Puerto Plata", portTimezone("Puerto Plata") = ?
console.log("\nDB port name resolution:");
console.log('  portTimezone("Puerto Plata") =', portTimezone("Puerto Plata"));
console.log('  portTimezone("Miami, FL") =', portTimezone("Miami, FL"));
console.log('  portTimezone("St. Thomas") =', portTimezone("St. Thomas"));
console.log('  portTimezone("Road Town (Tortola)") =', portTimezone("Road Town (Tortola)"));
console.log('  portTimezone("Great Stirrup Cay") =', portTimezone("Great Stirrup Cay"));

// The real test: after apply writes 11:00 UTC for Puerto Plata,
// the diff code reads it back and converts using portTimezone("Puerto Plata") = Santo_Domingo (UTC-4)
// 11:00 UTC -> 07:00 AST. Scraped = 07:00. Should match.
// BUT: what if the diff code uses the WRONG timezone?
// Compare: diff uses portTimezone(dbPc.title) where dbPc.title = "Puerto Plata"
// Apply uses portTimezone(sp.port) where sp.port = "Puerto Plata-Amber Cove, Dominicana"
// Both should resolve to America/Santo_Domingo... let's verify
const tz1 = portTimezone("Puerto Plata");
const tz2 = portTimezone("Puerto Plata-Amber Cove, Dominicana");
console.log("\nTimezone match check:");
console.log("  DB name tz:", tz1);
console.log("  Scraped name tz:", tz2);
console.log("  Match:", tz1 === tz2);
