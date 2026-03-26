import { resolveDbConfig, loadDbData } from "./src/diff/db";

async function check() {
  const dbConfig = await resolveDbConfig("ncl", "prod");
  const dbData = await loadDbData(dbConfig, "2026-02-15", "2026-02-16");

  for (const s of dbData.sailings) {
    const ship = dbData.shipById.get(s.idTopicEntity);
    if (!ship) continue;
    if (!ship.title.includes("Aqua")) continue;

    console.log("Sailing:", ship.title, s.title);
    console.log("  startDateTime raw:", s.startDateTime.toISOString());
    console.log("  endDateTime raw:", s.endDateTime.toISOString());

    console.log("\n  Port calls:");
    for (const pc of s.portCalls) {
      const startRaw = pc.startDateTime ? pc.startDateTime.toISOString() : "null";
      const endRaw = pc.endDateTime ? pc.endDateTime.toISOString() : "null";
      console.log("   ", pc.title, "| start:", startRaw, "| end:", endRaw);
    }
    break;
  }
}
check().catch(console.error);
