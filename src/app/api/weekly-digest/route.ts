import { getWeeklyDigest } from "@/lib/db";
import { jsonNoStore } from "@/lib/http";

export const dynamic = "force-dynamic";

// Last 28 days of overall activity + the week's top 3 agents. See README.
export function GET() {
  return jsonNoStore(getWeeklyDigest());
}
