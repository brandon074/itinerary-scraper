/**
 * Per–cruise-line configuration for TopicBookOptions / CompositeStyle sync (PHP parity).
 * Only lines with a non-null profile run; others log and no-op.
 */
export interface TopicBookStyleIds {
  standardBranded: number;
  premiumBranded: number;
  premiumLayout: number;
  standardLayout: number;
}

/** Product enums / SKUs for TopicBookOptions INSERT (must match your PHP / DB). */
export interface TopicBookProductConstants {
  skuStandardHardcover10x10: number;
  skuPremiumLayflat10x10: number;
  finishMatte: number;
  finishMatteEmbossed: number;
  coverHard: number;
  coverHardLayflat: number;
  bookSize10x10: number;
}

export interface TopicBookLineProfile {
  lineId: string;
  styleIds: TopicBookStyleIds;
  /** Ship display name → cover `Style.name` in DB */
  boatToCover: Record<string, string>;
  /** When itinerary ports include Juneau, prefer this map for listed ships */
  alaskaBoatToCover: Record<string, string>;
  productConstants: TopicBookProductConstants;
}
