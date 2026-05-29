import { getAgentScorecard } from "@/lib/db";
import { jsonNoStore } from "@/lib/http";

export const dynamic = "force-dynamic";

// One agent's last 14 days. 404 (with the agent's id echoed) when unknown.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const scorecard = getAgentScorecard(id);
  if (!scorecard) {
    return jsonNoStore({ error: "agent_not_found", id }, 404);
  }
  return jsonNoStore(scorecard);
}
