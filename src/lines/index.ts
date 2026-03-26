import type { CruiseLineConfig } from "../types";
import { carnivalConfig } from "./carnival";
import { nclConfig } from "./ncl";
import { mscConfig } from "./msc";
import { lindbladConfig } from "./lindblad";

export const CRUISE_LINES: Record<string, CruiseLineConfig> = {
  carnival: carnivalConfig,
  ncl: nclConfig,
  msc: mscConfig,
  lindblad: lindbladConfig,
};

export const VALID_LINE_IDS = Object.keys(CRUISE_LINES);

export function getCruiseLineConfig(id: string): CruiseLineConfig {
  const config = CRUISE_LINES[id.toLowerCase()];
  if (!config) {
    throw new Error(
      `Unknown cruise line "${id}". Valid options: ${VALID_LINE_IDS.join(", ")}`
    );
  }
  return config;
}
