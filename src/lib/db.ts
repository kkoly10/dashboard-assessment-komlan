// The sanctioned data path. All dashboard and API queries go through here.
//
// Backed by a local SQLite file (`data.db` at the project root). The seed
// script creates it; `pnpm dev` reads it. Both use the same `getDb()` handle
// below.
//
// Uses Node's built-in `node:sqlite` (stable in Node 22.5+) so there is no
// native compile step on `pnpm install`. Schema is documented in /schema.sql.

import { DatabaseSync } from "node:sqlite";
import path from "node:path";

const DB_PATH = path.join(process.cwd(), "data.db");

let _db: DatabaseSync | null = null;

/**
 * Returns a singleton SQLite handle. Lazy so that `import`-time side effects
 * don't open a file before the seed has had a chance to create it.
 *
 * Configured with WAL journaling and foreign-key enforcement, both of which
 * are off by default in SQLite and surprise people.
 */
export function getDb(): DatabaseSync {
  if (!_db) {
    _db = new DatabaseSync(DB_PATH);
    _db.exec("PRAGMA journal_mode = WAL");
    _db.exec("PRAGMA foreign_keys = ON");
  }
  return _db;
}

// ----- Row types -------------------------------------------------------------

export type AgentRow = {
  id: string;
  name: string;
  team: string;
  hire_date: string;
  created_at: string;
};

export type CallOutcome = "connected" | "voicemail" | "no_answer" | "busy" | "failed";

export type CallRow = {
  id: string;
  agent_id: string;
  customer_phone: string;
  started_at: string; // ISO 8601
  ended_at: string | null; // ISO 8601, null only for failed
  duration_seconds: number;
  outcome: CallOutcome;
  created_at: string;
};

// ----- Data layer ------------------------------------------------------------
//
// Every dashboard and API query lives here; the page and the four routes are
// thin callers. Two things every function honours:
//
//   1. "Connected" means `outcome = 'connected'`. Nothing else. In particular
//      we do NOT filter on duration_seconds — the seed contains a handful of
//      zero-duration "misclick" connects, and Dana's definition ("calls we
//      connected") counts them. They're real rows in the system of record.
//
//   2. A rolling window is the half-open interval [now - Nd, now). The upper
//      bound `< now` is load-bearing: the data legitimately contains calls
//      time-stamped slightly in the future (a call dialed at 9am UTC shows up
//      before 9am UTC has arrived for an earlier "now"). Those are NOT part of
//      "the last 7 days from right now" and must be excluded. Drop the upper
//      bound and the headline number inflates.
//
// `now` is injected (defaulting to the real clock) so the metric logic is
// testable against a fixed dataset — see db.test.ts.

const DAY_MS = 86_400_000;

/** ISO 8601 timestamp `days` before `now`. */
function isoDaysAgo(now: Date, days: number): string {
  return new Date(now.getTime() - days * DAY_MS).toISOString();
}

/** UTC calendar date (YYYY-MM-DD) of an instant. */
function utcDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** The N UTC calendar dates ending today, oldest first. */
function lastNDates(now: Date, n: number): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(utcDate(new Date(now.getTime() - i * DAY_MS)));
  return out;
}

function metaFor(now: Date, dates: string[]) {
  return {
    generated_at: now.toISOString(),
    window_start: dates[0],
    window_end: dates[dates.length - 1],
  };
}

/**
 * Count calls in the half-open window [fromISO, toISO). `connectedOnly`
 * restricts to connected calls; `agentId` restricts to one agent.
 */
function countCalls(
  db: DatabaseSync,
  fromISO: string,
  toISO: string,
  opts: { connectedOnly?: boolean; agentId?: string } = {},
): number {
  let sql = "SELECT COUNT(*) AS n FROM calls WHERE started_at >= $from AND started_at < $to";
  const params: Record<string, string> = { from: fromISO, to: toISO };
  if (opts.connectedOnly) sql += " AND outcome = 'connected'";
  if (opts.agentId) {
    sql += " AND agent_id = $agentId";
    params.agentId = opts.agentId;
  }
  return (db.prepare(sql).get(params) as { n: number }).n;
}

type DailyCount = { date: string; connected_count: number; total_count: number };

/**
 * Per-UTC-day connected/total counts across an inclusive date range, returned
 * as one entry per calendar day (zero-filled), oldest first. Optionally scoped
 * to a single agent.
 */
function dailyCounts(
  db: DatabaseSync,
  dates: string[],
  agentId?: string,
): DailyCount[] {
  let sql = `
    SELECT substr(started_at, 1, 10) AS d,
           SUM(CASE WHEN outcome = 'connected' THEN 1 ELSE 0 END) AS connected,
           COUNT(*) AS total
      FROM calls
     WHERE substr(started_at, 1, 10) >= $start AND substr(started_at, 1, 10) <= $end`;
  const params: Record<string, string> = { start: dates[0], end: dates[dates.length - 1] };
  if (agentId) {
    sql += " AND agent_id = $agentId";
    params.agentId = agentId;
  }
  sql += " GROUP BY d";
  const rows = db.prepare(sql).all(params) as { d: string; connected: number; total: number }[];
  const byDate = new Map(rows.map((r) => [r.d, r]));
  return dates.map((date) => {
    const r = byDate.get(date);
    return {
      date,
      connected_count: r ? r.connected : 0,
      total_count: r ? r.total : 0,
    };
  });
}

// ----- Headline metric + week-over-week (dashboard) --------------------------

export type Headline = {
  connected_last_7: number;
  connected_prior_7: number;
  /** last_7 − prior_7. Positive = improving. */
  delta: number;
  /** Fractional change vs. prior week, or null when the prior week was zero. */
  delta_pct: number | null;
};

/**
 * THE number Dana checks every Monday: connected calls in the rolling last 7
 * days, plus the prior 7 days for a week-over-week comparison.
 */
export function getHeadline(now: Date = new Date(), db: DatabaseSync = getDb()): Headline {
  const nowISO = now.toISOString();
  const last7 = countCalls(db, isoDaysAgo(now, 7), nowISO, { connectedOnly: true });
  const prior7 = countCalls(db, isoDaysAgo(now, 14), isoDaysAgo(now, 7), { connectedOnly: true });
  return {
    connected_last_7: last7,
    connected_prior_7: prior7,
    delta: last7 - prior7,
    delta_pct: prior7 === 0 ? null : (last7 - prior7) / prior7,
  };
}

// ----- Agents needing attention (dashboard) ----------------------------------

export type AgentAttention = {
  id: string;
  name: string;
  team: string;
  connected_last_7: number;
  connected_prior_7: number;
  delta: number;
  total_last_7: number;
  connect_rate_last_7: number; // 0–1
};

/**
 * Every agent's week-over-week connected calls and connect rate, sorted so the
 * people Dana should talk to first (biggest drop in connects) come first. The
 * page decides how many to show and how to flag them.
 */
export function getAgentsAttention(
  now: Date = new Date(),
  db: DatabaseSync = getDb(),
): AgentAttention[] {
  const rows = db
    .prepare(
      `
      SELECT a.id, a.name, a.team,
             SUM(CASE WHEN c.outcome = 'connected'
                       AND c.started_at >= $from7 AND c.started_at < $now
                      THEN 1 ELSE 0 END) AS connected_last_7,
             SUM(CASE WHEN c.started_at >= $from7 AND c.started_at < $now
                      THEN 1 ELSE 0 END) AS total_last_7,
             SUM(CASE WHEN c.outcome = 'connected'
                       AND c.started_at >= $from14 AND c.started_at < $from7
                      THEN 1 ELSE 0 END) AS connected_prior_7
        FROM agents a
        LEFT JOIN calls c ON c.agent_id = a.id
       GROUP BY a.id`,
    )
    .all({
      now: now.toISOString(),
      from7: isoDaysAgo(now, 7),
      from14: isoDaysAgo(now, 14),
    }) as Array<{
    id: string;
    name: string;
    team: string;
    connected_last_7: number;
    total_last_7: number;
    connected_prior_7: number;
  }>;

  return rows
    .map((r) => ({
      id: r.id,
      name: r.name,
      team: r.team,
      connected_last_7: r.connected_last_7,
      connected_prior_7: r.connected_prior_7,
      delta: r.connected_last_7 - r.connected_prior_7,
      total_last_7: r.total_last_7,
      connect_rate_last_7:
        r.total_last_7 === 0 ? 0 : r.connected_last_7 / r.total_last_7,
    }))
    .sort((a, b) => a.delta - b.delta || a.connect_rate_last_7 - b.connect_rate_last_7);
}

// ----- /api/weekly-digest ----------------------------------------------------

export type WeeklyDigest = {
  data: Array<DailyCount & { by_team: Record<string, number> }>;
  top_agents: Array<{ name: string; team: string; connected_count: number }>;
  meta: ReturnType<typeof metaFor>;
};

export function getWeeklyDigest(
  now: Date = new Date(),
  db: DatabaseSync = getDb(),
): WeeklyDigest {
  const dates = lastNDates(now, 28);
  const daily = dailyCounts(db, dates);

  // Connected calls per day per team, for the `by_team` map.
  const teamRows = db
    .prepare(
      `
      SELECT substr(c.started_at, 1, 10) AS d, a.team AS team, COUNT(*) AS n
        FROM calls c
        JOIN agents a ON a.id = c.agent_id
       WHERE c.outcome = 'connected'
         AND substr(c.started_at, 1, 10) >= $start
         AND substr(c.started_at, 1, 10) <= $end
       GROUP BY d, a.team`,
    )
    .all({ start: dates[0], end: dates[dates.length - 1] }) as Array<{
    d: string;
    team: string;
    n: number;
  }>;
  const byDate = new Map<string, Record<string, number>>();
  for (const r of teamRows) {
    const m = byDate.get(r.d) ?? {};
    m[r.team] = r.n;
    byDate.set(r.d, m);
  }

  const top_agents = db
    .prepare(
      `
      SELECT a.name AS name, a.team AS team, COUNT(*) AS connected_count
        FROM calls c
        JOIN agents a ON a.id = c.agent_id
       WHERE c.outcome = 'connected' AND c.started_at >= $from AND c.started_at < $to
       GROUP BY a.id
       ORDER BY connected_count DESC, a.name ASC
       LIMIT 3`,
    )
    .all({ from: isoDaysAgo(now, 7), to: now.toISOString() }) as Array<{
    name: string;
    team: string;
    connected_count: number;
  }>;

  return {
    data: daily.map((d) => ({ ...d, by_team: byDate.get(d.date) ?? {} })),
    top_agents,
    meta: metaFor(now, dates),
  };
}

// ----- /api/agents/[id]/scorecard --------------------------------------------

export type AgentScorecard = {
  agent: { id: string; name: string; team: string; hire_date: string };
  last_14_days: DailyCount[];
  totals: {
    connected_last_7: number;
    connected_prior_7: number;
    connect_rate_last_7: number; // 0–1
  };
  meta: ReturnType<typeof metaFor>;
};

/** One agent's last 14 days, or null if the id doesn't exist (→ 404). */
export function getAgentScorecard(
  id: string,
  now: Date = new Date(),
  db: DatabaseSync = getDb(),
): AgentScorecard | null {
  const agent = db
    .prepare("SELECT id, name, team, hire_date FROM agents WHERE id = ?")
    .get(id) as { id: string; name: string; team: string; hire_date: string } | undefined;
  if (!agent) return null;

  const dates = lastNDates(now, 14);
  const nowISO = now.toISOString();
  const connected_last_7 = countCalls(db, isoDaysAgo(now, 7), nowISO, {
    connectedOnly: true,
    agentId: id,
  });
  const total_last_7 = countCalls(db, isoDaysAgo(now, 7), nowISO, { agentId: id });

  return {
    agent,
    last_14_days: dailyCounts(db, dates, id),
    totals: {
      connected_last_7,
      connected_prior_7: countCalls(db, isoDaysAgo(now, 14), isoDaysAgo(now, 7), {
        connectedOnly: true,
        agentId: id,
      }),
      connect_rate_last_7: total_last_7 === 0 ? 0 : connected_last_7 / total_last_7,
    },
    meta: metaFor(now, dates),
  };
}

// ----- /api/teams/[name]/summary ---------------------------------------------

export type TeamSummary = {
  team: { name: string; agent_count: number };
  last_7_days: { connected_count: number; total_count: number; connect_rate: number };
  agents: Array<{ id: string; name: string; connected_count: number; total_count: number }>;
  meta: ReturnType<typeof metaFor>;
};

/** One team's last-7-day roll-up, or null if no agents on the team (→ 404). */
export function getTeamSummary(
  name: string,
  now: Date = new Date(),
  db: DatabaseSync = getDb(),
): TeamSummary | null {
  const agents = db
    .prepare(
      `
      SELECT a.id, a.name,
             SUM(CASE WHEN c.outcome = 'connected'
                       AND c.started_at >= $from AND c.started_at < $to
                      THEN 1 ELSE 0 END) AS connected_count,
             SUM(CASE WHEN c.started_at >= $from AND c.started_at < $to
                      THEN 1 ELSE 0 END) AS total_count
        FROM agents a
        LEFT JOIN calls c ON c.agent_id = a.id
       WHERE a.team = $name
       GROUP BY a.id
       ORDER BY connected_count DESC, a.name ASC`,
    )
    .all({ name, from: isoDaysAgo(now, 7), to: now.toISOString() }) as Array<{
    id: string;
    name: string;
    connected_count: number;
    total_count: number;
  }>;

  if (agents.length === 0) return null;

  const connected = agents.reduce((s, a) => s + a.connected_count, 0);
  const total = agents.reduce((s, a) => s + a.total_count, 0);

  return {
    team: { name, agent_count: agents.length },
    last_7_days: {
      connected_count: connected,
      total_count: total,
      connect_rate: total === 0 ? 0 : connected / total,
    },
    agents,
    meta: metaFor(now, lastNDates(now, 7)),
  };
}
