import type { TopicBookLineProfile, TopicBookProductConstants, TopicBookStyleIds } from "./types";

/** Default ship → cover map (NCL). Same for dev/prod unless you split later. */
const NCL_BOAT_TO_COVER: Record<string, string> = {
  "Norwegian Aqua": "Aqua Cover v2",
  "Norwegian Bliss": "Bliss Mexico Cover v2",
  "Norwegian Breakaway": "Breakaway Cover v2",
  "Norwegian Dawn": "Dawn Cover v2",
  "Norwegian Encore": "Encore Caribbean Cover v2",
  "Norwegian Epic": "Epic Cover v2",
  "Norwegian Escape": "Escape Caribbean Cover v2",
  "Norwegian Gem": "Gem Cover v2",
  "Norwegian Getaway": "Getaway Cover v2",
  "Norwegian Jade": "Jade Mexico Cover v2",
  "Norwegian Jewel": "Jewel Cover v2",
  "Norwegian Joy": "Joy Caribbean Cover v2",
  "Norwegian Luna": "Luna Cover v1",
  "Norwegian Pearl": "Pearl Cover v2",
  "Norwegian Prima": "Prima Caribbean Cover v2",
  "Norwegian Sky": "Sky Cover v2",
  "Norwegian Spirit": "Spirit Cover v2",
  "Norwegian Star": "Star Cover v2",
  "Norwegian Sun": "Sun Cover v2",
  "Norwegian Viva": "Viva Cover v2",
  "Pride of America": "POA Cover v2",
};

const NCL_ALASKA_BOAT_TO_COVER: Record<string, string> = {
  "Norwegian Bliss": "Bliss Alaska Cover v2",
  "Norwegian Encore": "Encore Alaska Cover v2",
  "Norwegian Joy": "Joy Alaska Cover v2",
};

/** PHP NCL dev DB */
const NCL_STYLE_IDS_DEV: TopicBookStyleIds = {
  standardBranded: 932,
  premiumBranded: 933,
  premiumLayout: 934,
  standardLayout: 935,
};

/** PHP NCL prod DB (createTopicBookOptions prod) */
const NCL_STYLE_IDS_PROD: TopicBookStyleIds = {
  standardBranded: 925,
  premiumBranded: 926,
  premiumLayout: 953,
  standardLayout: 952,
};

/** PHP: trSKU_CUSTOM_BOOK_HARDCOVER_10x10 / trSKU_CUSTOM_BOOK_HARDCOVER_LAYFLAT_10x10 */
const NCL_SKU_HARDCOVER_10x10 = 13041;
const NCL_SKU_LAYFLAT_10x10 = 13042;

function readInt(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined || raw === "") return fallback;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid integer for env ${key}: "${raw}"`);
  }
  return n;
}

/**
 * Dev uses 932–935; prod uses 925/926/953/952. Override prod with:
 *   NCL_TBO_PROD_STANDARD_BRANDED, NCL_TBO_PROD_PREMIUM_BRANDED,
 *   NCL_TBO_PROD_PREMIUM_LAYOUT, NCL_TBO_PROD_STANDARD_LAYOUT
 */
function nclStyleIdsForEnv(dbEnv: string): TopicBookStyleIds {
  if (dbEnv === "prod") {
    return {
      standardBranded: readInt(
        "NCL_TBO_PROD_STANDARD_BRANDED",
        NCL_STYLE_IDS_PROD.standardBranded
      ),
      premiumBranded: readInt(
        "NCL_TBO_PROD_PREMIUM_BRANDED",
        NCL_STYLE_IDS_PROD.premiumBranded
      ),
      premiumLayout: readInt(
        "NCL_TBO_PROD_PREMIUM_LAYOUT",
        NCL_STYLE_IDS_PROD.premiumLayout
      ),
      standardLayout: readInt(
        "NCL_TBO_PROD_STANDARD_LAYOUT",
        NCL_STYLE_IDS_PROD.standardLayout
      ),
    };
  }
  return { ...NCL_STYLE_IDS_DEV };
}

/**
 * SKUs default to PHP `trSKU_CUSTOM_BOOK_*` (13041 / 13042). Override with
 * NCL_TBO_SKU_STANDARD / NCL_TBO_SKU_PREMIUM if your DB differs.
 * Finish/cover/bookSize: NCL_TBO_FINISH_MATTE, etc. (defaults 1/2 as in many PHP installs).
 */
function nclProductConstants(): TopicBookProductConstants {
  const s1 = readInt("NCL_TBO_SKU_STANDARD", NCL_SKU_HARDCOVER_10x10);
  const s2 = readInt("NCL_TBO_SKU_PREMIUM", NCL_SKU_LAYFLAT_10x10);
  return {
    skuStandardHardcover10x10: s1,
    skuPremiumLayflat10x10: s2,
    finishMatte: readInt("NCL_TBO_FINISH_MATTE", 1),
    finishMatteEmbossed: readInt("NCL_TBO_FINISH_MATTE_EMBOSSED", 2),
    coverHard: readInt("NCL_TBO_COVER_HARD", 1),
    coverHardLayflat: readInt("NCL_TBO_COVER_HARD_LAYFLAT", 2),
    bookSize10x10: readInt("NCL_TBO_BOOK_SIZE", 1),
  };
}

export function getNclTopicBookProfile(dbEnv: string): TopicBookLineProfile {
  return {
    lineId: "ncl",
    styleIds: nclStyleIdsForEnv(dbEnv),
    boatToCover: { ...NCL_BOAT_TO_COVER },
    alaskaBoatToCover: { ...NCL_ALASKA_BOAT_TO_COVER },
    productConstants: nclProductConstants(),
  };
}
