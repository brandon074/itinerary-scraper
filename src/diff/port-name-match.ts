function foldAscii(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/["']/g, "")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function firstSegment(name: string): string {
  return foldAscii(name).split(",")[0]?.trim() ?? "";
}

function splitAliasParts(s: string): string[] {
  return s
    .split(/[\/|]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function cityAliases(name: string): string[] {
  const base = firstSegment(name);
  if (!base) return [];

  const out = new Set<string>();
  out.add(base);

  const paren = base.match(/\(([^)]+)\)/);
  if (paren) {
    const inside = (paren[1] ?? "").trim();
    const outside = base.replace(/\(([^)]+)\)/g, " ").replace(/\s+/g, " ").trim();
    if (inside) out.add(inside);
    if (outside) out.add(outside);

    // Region(country) wrapper: "Portugal (Lisbon)" -> prefer "lisbon" alias.
    const outsideWords = outside.split(/\s+/).filter(Boolean);
    if (outsideWords.length <= 1 && inside) out.add(inside);

    for (const p of splitAliasParts(inside)) out.add(p);
    for (const p of splitAliasParts(outside)) out.add(p);
  } else {
    for (const p of splitAliasParts(base)) out.add(p);
  }

  return [...out].map((s) => s.replace(/\./g, "").replace(/\s+/g, " ").trim());
}

/** Stable city key used in sailing identity keys. */
export function normalizePortCity(name: string): string {
  const aliases = cityAliases(name);
  if (aliases.length === 0) return "";
  // Prefer shortest non-trivial alias so "Portugal (Lisbon)" keys by "lisbon".
  aliases.sort((a, b) => a.length - b.length);
  return aliases[0] ?? "";
}

/** Fuzzy equality for DB/scraped port labels. */
export function portNamesMatch(dbName: string, scrapedName: string): boolean {
  const dbAliases = cityAliases(dbName);
  const scAliases = cityAliases(scrapedName);
  if (dbAliases.length === 0 || scAliases.length === 0) return false;

  const dbFull = foldAscii(dbName).replace(/\./g, "");
  const scFull = foldAscii(scrapedName).replace(/\./g, "");

  for (const d of dbAliases) {
    for (const s of scAliases) {
      if (d === s) return true;
      if (d.length >= 4 && scFull.includes(d)) return true;
      if (s.length >= 4 && dbFull.includes(s)) return true;
      if (d.length >= 5 && s.includes(d)) return true;
      if (s.length >= 5 && d.includes(s)) return true;
    }
  }
  return false;
}
