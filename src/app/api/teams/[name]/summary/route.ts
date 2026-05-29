import { getTeamSummary } from "@/lib/db";
import { jsonNoStore } from "@/lib/http";

export const dynamic = "force-dynamic";

// One team's last-7-day roll-up. The [name] segment arrives URL-decoded by
// Next.js (e.g. "West%20Coast" → "West Coast"). 404 when the team has no agents.
export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const summary = getTeamSummary(name);
  if (!summary) {
    return jsonNoStore({ error: "team_not_found", name }, 404);
  }
  return jsonNoStore(summary);
}
