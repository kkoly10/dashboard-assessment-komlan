import Image from "next/image";
import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getAgentsAttention, getHeadline, type AgentAttention } from "@/lib/db";

// The dashboard must always show live numbers — never a cached render.
export const dynamic = "force-dynamic";

function pct(rate: number): string {
  return `${Math.round(rate * 100)}%`;
}

/** Big trend pill next to the headline number: ▲/▼ delta and % vs prior week. */
function TrendPill({ delta, deltaPct }: { delta: number; deltaPct: number | null }) {
  const up = delta > 0;
  const flat = delta === 0;
  const color = flat ? "text-muted" : up ? "text-success" : "text-warning";
  const Icon = flat ? Minus : up ? ArrowUp : ArrowDown;
  const pctLabel = deltaPct === null ? "—" : `${up ? "+" : ""}${Math.round(deltaPct * 100)}%`;
  return (
    <span className={`inline-flex items-center gap-1.5 font-mono text-sm ${color}`}>
      <Icon className="h-4 w-4" aria-hidden />
      <span className="tabular-nums">
        {up ? "+" : ""}
        {delta} ({pctLabel})
      </span>
    </span>
  );
}

/** Why an agent is on the watch list. Null = doing fine, no badge. */
function attentionReason(a: AgentAttention): { label: string; tone: string } | null {
  if (a.total_last_7 === 0) return { label: "silent", tone: "bg-warning/15 text-warning" };
  if (a.delta < 0) return { label: "declining", tone: "bg-warning/15 text-warning" };
  return null;
}

/** Per-row delta in the table's "vs prior" column. */
function DeltaCell({ delta }: { delta: number }) {
  if (delta === 0) return <span className="text-muted tabular-nums">±0</span>;
  const up = delta > 0;
  return (
    <span className={`tabular-nums ${up ? "text-success" : "text-warning"}`}>
      {up ? "+" : ""}
      {delta}
    </span>
  );
}

export default function Page() {
  const headline = getHeadline();
  // Already sorted worst-first (biggest week-over-week drop). Dana starts at the top.
  const agents = getAgentsAttention();
  const flaggedCount = agents.filter((a) => attentionReason(a) !== null).length;
  // Rendered per request (force-dynamic), so this reflects the moment the data was read.
  const updated = new Date().toUTCString();

  return (
    <div className="min-h-screen">
      {/* Header — black ArmorHQ mark sits on a white chip so it reads on the dark theme. */}
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-content items-center gap-3 px-4 py-4 sm:px-6">
          <span className="inline-flex items-center rounded-md bg-white px-2 py-1.5 shadow-sm">
            <Image src="/logo.png" alt="ArmorHQ" width={251} height={61} priority className="h-5 w-auto" />
          </span>
          <div className="leading-tight">
            <div className="text-sm font-semibold">ArmorHQ</div>
            <div className="text-xs text-muted">Sales Performance</div>
          </div>
          <div className="ml-auto hidden text-right text-xs text-muted sm:block">
            updated {updated}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-content space-y-8 px-4 py-8 sm:px-6">
        {/* The number Dana checks every Monday. */}
        <Card className="p-6 sm:p-8">
          <p className="text-sm text-muted">Connected calls · last 7 days</p>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <span className="font-mono text-5xl font-semibold tabular-nums sm:text-6xl">
              {headline.connected_last_7.toLocaleString()}
            </span>
            <TrendPill delta={headline.delta} deltaPct={headline.delta_pct} />
          </div>
          <p className="mt-3 text-xs text-muted">
            {headline.connected_prior_7.toLocaleString()} connected the previous 7 days · rolling
            window, live from the database
          </p>
        </Card>

        {/* Who to talk to Monday morning. */}
        <section>
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-lg font-semibold">Who to talk to Monday</h2>
            <span className="text-xs text-muted">
              {flaggedCount} {flaggedCount === 1 ? "agent needs" : "agents need"} a look
            </span>
          </div>
          <p className="mt-1 text-sm text-muted">
            Every agent, ranked by week-over-week change. Start at the top.
          </p>

          <Card className="mt-3 overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Agent</TableHead>
                  <TableHead className="text-right">Connected · 7d</TableHead>
                  <TableHead className="text-right">vs prior</TableHead>
                  <TableHead className="text-right">Connect rate</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {agents.map((a) => {
                  const reason = attentionReason(a);
                  return (
                    <TableRow key={a.id}>
                      <TableCell className="py-3">
                        <div className="font-medium text-foreground">{a.name}</div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-muted">{a.team}</span>
                          {reason && (
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${reason.tone}`}
                            >
                              {reason.label}
                            </span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-right font-mono tabular-nums">
                        {a.connected_last_7}
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        <DeltaCell delta={a.delta} />
                      </TableCell>
                      <TableCell className="text-right font-mono tabular-nums text-muted">
                        {pct(a.connect_rate_last_7)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>
        </section>
      </main>
    </div>
  );
}
