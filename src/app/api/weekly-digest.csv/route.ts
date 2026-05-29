import { getWeeklyDigest } from "@/lib/db";
import { bodyNoStore } from "@/lib/http";

export const dynamic = "force-dynamic";

/** RFC 4180 escaping: quote a field iff it contains a comma, quote or newline. */
function csvCell(value: string | number): string {
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The single team with the most connected calls that day (alphabetical tie-break). */
function topTeam(byTeam: Record<string, number>): { team: string; connects: number } {
  const ranked = Object.entries(byTeam).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  if (ranked.length === 0) return { team: "", connects: 0 };
  return { team: ranked[0][0], connects: ranked[0][1] };
}

// Same daily data as /api/weekly-digest, shaped for a spreadsheet drop-in.
export function GET() {
  const { data } = getWeeklyDigest();

  const header = ["date", "connected_count", "total_count", "top_team", "top_team_connects"];
  const rows = data.map((d) => {
    const top = topTeam(d.by_team);
    return [d.date, d.connected_count, d.total_count, top.team, top.connects];
  });

  const csv = [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  return bodyNoStore(csv, "text/csv");
}
