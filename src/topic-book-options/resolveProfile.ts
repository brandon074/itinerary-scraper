import type { TopicBookLineProfile } from "./types";
import { getNclTopicBookProfile } from "./nclProfile";

/**
 * Select topic-book profile by CLI line id and DB tier (dev/prod).
 * Carnival / MSC / Lindblad: add `getCarnivalTopicBookProfile` etc. and branch here.
 */
export function resolveTopicBookProfile(
  lineId: string,
  dbEnv: string
): TopicBookLineProfile | null {
  switch (lineId.toLowerCase()) {
    case "ncl":
      return getNclTopicBookProfile(dbEnv);
    default:
      return null;
  }
}
