import type { Connection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { DbConfig } from "../diff/types";
import { openMysqlConnection } from "../diff/db";
import { resolveTopicBookProfile } from "./resolveProfile";
import type { TopicBookLineProfile } from "./types";

export interface RunTopicBookOptionsParams {
  dbConfig: DbConfig;
  lineId: string;
  /** Same as diff CLI: "dev" | "prod" — selects theme IDs / profile branch */
  dbEnv: string;
  shipFilter?: string;
}

/** Locales TreeRing uses for TopicBookOptions (matches prod TopicBookOptions.language). */
const TOPIC_BOOK_LOCALES = ["en", "es", "de", "fr", "it", "pt"] as const;
type TopicBookLocale = (typeof TOPIC_BOOK_LOCALES)[number];

const TOPIC_BOOK_LABELS: Record<
  TopicBookLocale,
  {
    standardTitle: string;
    premiumTitle: string;
    standardDesc: string;
    premiumDesc: string;
  }
> = {
  en: {
    standardTitle: "Standard (up to 28 Pages)",
    premiumTitle: "Premium (up to 34 Pages)",
    standardDesc: "Traditional binding, Matte hard cover",
    premiumDesc: "Beautiful layflat pages, Embossed hard cover",
  },
  es: {
    standardTitle: "Estándar (hasta 28 páginas)",
    premiumTitle: "Premium (hasta 34 páginas)",
    standardDesc: "Encuadernado tradicional,  Tapa dura acabado mate",
    premiumDesc: "Páginas en hermosa apertura plana, Tapa dura con relieve",
  },
  de: {
    standardTitle: "Standard (bis zu 28 Seiten)",
    premiumTitle: "Premium (bis zu 34 Seiten)",
    standardDesc: "Klassische Bindung, Mattes Hardcover",
    premiumDesc: "Wunderschöne Layflat-Seiten, Geprägtes Hardcover",
  },
  fr: {
    standardTitle: "Standard (jusqu'à 28 pages)",
    premiumTitle: "Premium (jusqu'à 34 pages)",
    standardDesc: "Reliure traditionnelle, Couverture rigide mate",
    premiumDesc: "Magnifiques pages layflat, Couverture rigide embossée",
  },
  it: {
    standardTitle: "Standard (fino a 28 pagine)",
    premiumTitle: "Premium (fino a 34 pagine)",
    standardDesc: "Rilegatura tradizionale, Copertina rigida opaca",
    premiumDesc: "Bellissime pagine layflat, Copertina rigida in rilievo",
  },
  pt: {
    standardTitle: "Padrão (até 28 páginas)",
    premiumTitle: "Premium (até 34 páginas)",
    standardDesc: "Encadernação tradicional, Capa dura fosca",
    premiumDesc: "Páginas layflat lindíssimas, Capa dura em alto-relevo",
  },
};

function labelsForLanguage(language: string) {
  return TOPIC_BOOK_LABELS[language as TopicBookLocale] ?? TOPIC_BOOK_LABELS.en;
}

function optionTitle(
  sku: number,
  language: string,
  premiumSku: number
): string {
  const L = labelsForLanguage(language);
  return sku === premiumSku ? L.premiumTitle : L.standardTitle;
}

function optionDescription(
  sku: number,
  language: string,
  premiumSku: number
): string {
  const L = labelsForLanguage(language);
  return sku === premiumSku ? L.premiumDesc : L.standardDesc;
}

function coverStyleForTopic(
  profile: TopicBookLineProfile,
  shipName: string,
  portsConcat: string
): string | null {
  let cover = profile.boatToCover[shipName] ?? null;
  if (portsConcat.includes("Juneau")) {
    cover = profile.alaskaBoatToCover[shipName] ?? cover;
  }
  return cover;
}

async function getStyleIdByName(
  conn: Connection,
  name: string
): Promise<number | null> {
  const [rows] = await conn.execute<RowDataPacket[]>(
    "SELECT idStyle FROM Style WHERE name = ? LIMIT 1",
    [name]
  );
  if (rows.length === 0) return null;
  return rows[0]!.idStyle as number;
}

async function getOrCreateCompositeStyleId(
  conn: Connection,
  name: string
): Promise<number> {
  const [existing] = await conn.execute<RowDataPacket[]>(
    "SELECT idCompositeStyle FROM CompositeStyle WHERE name = ? LIMIT 1",
    [name]
  );
  if (existing.length > 0) {
    return existing[0]!.idCompositeStyle as number;
  }
  const [res] = await conn.execute<ResultSetHeader>(
    "INSERT INTO CompositeStyle (name) VALUES (?)",
    [name]
  );
  console.log(`  Inserted CompositeStyle "${name}" id=${res.insertId}`);
  return res.insertId;
}

async function replaceCompositeStyleDetails(
  conn: Connection,
  idCompositeStyle: number,
  themes: Array<{ idTheme: number; isCoverTheme: number }>
): Promise<void> {
  await conn.execute("DELETE FROM CompositeStyleDetails WHERE idCompositeStyle = ?", [
    idCompositeStyle,
  ]);
  for (const row of themes) {
    await conn.execute(
      `INSERT INTO CompositeStyleDetails (idCompositeStyle, idTheme, isCoverTheme)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE isCoverTheme = VALUES(isCoverTheme)`,
      [idCompositeStyle, row.idTheme, row.isCoverTheme]
    );
  }
}

async function processTopic(
  conn: Connection,
  profile: TopicBookLineProfile,
  row: { idTopic: number; shipName: string; ports: string }
): Promise<void> {
  const { idTopic, shipName, ports } = row;
  const pc = profile.productConstants;
  const sid = profile.styleIds;

  const coverStyleName = coverStyleForTopic(profile, shipName, ports);
  if (!coverStyleName) {
    console.log(
      `Topic ${idTopic}: no cover style mapping for ship "${shipName}" — skip.`
    );
    return;
  }

  const coverThemeId = await getStyleIdByName(conn, coverStyleName);
  if (coverThemeId == null) {
    console.log(
      `Topic ${idTopic}: cover Style "${coverStyleName}" not found — skip.`
    );
    return;
  }

  const standardCompositeName = `${coverStyleName} Standard Branded Style`;
  const premiumCompositeName = `${coverStyleName} Premium Branded Style`;

  const standardCompositeId = await getOrCreateCompositeStyleId(
    conn,
    standardCompositeName
  );
  const premiumCompositeId = await getOrCreateCompositeStyleId(
    conn,
    premiumCompositeName
  );

  const standardThemes = [
    { idTheme: sid.standardBranded, isCoverTheme: 0 },
    { idTheme: sid.standardLayout, isCoverTheme: 0 },
    { idTheme: coverThemeId, isCoverTheme: 1 },
  ];
  const premiumThemes = [
    { idTheme: sid.premiumBranded, isCoverTheme: 0 },
    { idTheme: sid.premiumLayout, isCoverTheme: 0 },
    { idTheme: coverThemeId, isCoverTheme: 1 },
  ];

  await replaceCompositeStyleDetails(conn, standardCompositeId, standardThemes);
  await replaceCompositeStyleDetails(conn, premiumCompositeId, premiumThemes);

  const [existingOpts] = await conn.execute<RowDataPacket[]>(
    "SELECT idCompositeStyle, sku FROM TopicBookOptions WHERE idTopic = ?",
    [idTopic]
  );

  if (existingOpts.length > 0) {
    for (const opt of existingOpts) {
      const sku = Number(opt.sku);
      const targetComposite =
        sku === pc.skuStandardHardcover10x10
          ? standardCompositeId
          : sku === pc.skuPremiumLayflat10x10
            ? premiumCompositeId
            : null;
      if (targetComposite == null) continue;
      const current = Number(opt.idCompositeStyle);
      if (current === targetComposite) continue;
      await conn.execute(
        "UPDATE TopicBookOptions SET idCompositeStyle = ? WHERE idTopic = ? AND sku = ?",
        [targetComposite, idTopic, sku]
      );
      console.log(
        `Topic ${idTopic}: updated TopicBookOptions sku=${sku} → composite ${targetComposite}`
      );
    }
    return;
  }

  const inserts: Array<{
    sku: number;
    idCompositeStyle: number;
    finishType: number;
    coverType: number;
    language: string;
  }> = [];
  for (const language of TOPIC_BOOK_LOCALES) {
    inserts.push(
      {
        sku: pc.skuStandardHardcover10x10,
        idCompositeStyle: standardCompositeId,
        finishType: pc.finishMatte,
        coverType: pc.coverHard,
        language,
      },
      {
        sku: pc.skuPremiumLayflat10x10,
        idCompositeStyle: premiumCompositeId,
        finishType: pc.finishMatteEmbossed,
        coverType: pc.coverHardLayflat,
        language,
      }
    );
  }

  for (const ins of inserts) {
    const title = optionTitle(ins.sku, ins.language, pc.skuPremiumLayflat10x10);
    const desc = optionDescription(
      ins.sku,
      ins.language,
      pc.skuPremiumLayflat10x10
    );
    await conn.execute(
      `INSERT INTO TopicBookOptions
        (idTopic, sku, idCompositeStyle, finishType, coverType, bookSize, optionTitle, optionDescription, language)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        idTopic,
        ins.sku,
        ins.idCompositeStyle,
        ins.finishType,
        ins.coverType,
        pc.bookSize10x10,
        title,
        desc,
        ins.language,
      ]
    );
  }
  console.log(
    `Topic ${idTopic}: created TopicBookOptions (${TOPIC_BOOK_LOCALES.join("/")} × standard/premium).`
  );
}

/**
 * Sync CompositeStyle / CompositeStyleDetails / TopicBookOptions for topics (PHP scripts parity).
 */
export async function runTopicBookOptions(
  params: RunTopicBookOptionsParams
): Promise<void> {
  const { dbConfig, lineId, dbEnv, shipFilter } = params;
  const profile = resolveTopicBookProfile(lineId, dbEnv);
  if (!profile) {
    console.log(
      `Topic book options: not implemented for line "${lineId}" — skipping.`
    );
    return;
  }

  console.log("\n─── Topic book options ───");
  console.log(`Line: ${lineId}, DB env: ${dbEnv}`);
  if (shipFilter) console.log(`Ship filter: ${shipFilter}`);

  let sql = `
    SELECT te.title AS shipName, t.idTopic,
      GROUP_CONCAT(ports.title ORDER BY ti.startDateTime SEPARATOR ';') AS ports
    FROM Topic t
    INNER JOIN TopicEntity te ON te.id = t.idTopicEntity
    INNER JOIN TopicItem ti ON ti.idTopic = t.idTopic
    INNER JOIN TopicEntity ports ON ports.type = 3 AND ports.id = ti.idTopicEntity
    WHERE t.ownedBy = 0`;
  const qparams: string[] = [];
  if (shipFilter) {
    sql += " AND te.title = ?";
    qparams.push(shipFilter);
  }
  sql += " GROUP BY t.idTopic, te.title";

  const conn = await openMysqlConnection(dbConfig);
  try {
    const [rows] = await conn.execute<RowDataPacket[]>(sql, qparams);
    console.log(`Processing ${rows.length} topic(s).`);
    let ok = 0;
    let skipped = 0;
    for (const r of rows) {
      try {
        await processTopic(conn, profile, {
          idTopic: r.idTopic as number,
          shipName: r.shipName as string,
          ports: (r.ports as string) || "",
        });
        ok++;
      } catch (err) {
        skipped++;
        console.error(
          `Topic ${r.idTopic}: error — ${err instanceof Error ? err.message : err}`
        );
      }
    }
    console.log(`Topic book options finished (${ok} processed, ${skipped} errors).`);
  } finally {
    await conn.end();
  }
}
