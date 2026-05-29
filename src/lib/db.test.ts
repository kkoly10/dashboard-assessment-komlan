import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  getAgentScorecard,
  getHeadline,
  getTeamSummary,
  getWeeklyDigest,
} from "./db";

// These tests pin the metric definitions QA will verify monthly. They run
// against a tiny in-memory database with hand-placed calls and a frozen clock,
// so the numbers are exact and don't drift with the real date.
//
// The headline number ("connected calls in the rolling last 7 days") is easy
// to get subtly wrong in two ways, and both are exercised below:
//   1. Forgetting the upper bound and counting future-dated calls.
//   2. Filtering out zero-duration connects that are, by definition, connects.

const SCHEMA = readFileSync(new URL("../../schema.sql", import.meta.url), "utf8");
const NOW = new Date("2026-03-15T12:00:00.000Z");
const AGENT = "agent-1";

function daysFromNow(days: number): string {
  return new Date(NOW.getTime() + days * 86_400_000).toISOString();
}

/** Build an in-memory db with one agent and the given calls. */
function makeDb(
  calls: Array<{ started_at: string; outcome: string; duration_seconds?: number }>,
): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  db.prepare("INSERT INTO agents (id, name, team, hire_date) VALUES (?, ?, ?, ?)").run(
    AGENT,
    "Test Agent",
    "Test Team",
    "2025-01-01",
  );
  const insert = db.prepare(
    "INSERT INTO calls (id, agent_id, customer_phone, started_at, ended_at, duration_seconds, outcome) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  calls.forEach((c, i) => {
    insert.run(
      `call-${i}`,
      AGENT,
      "+15555550000",
      c.started_at,
      c.outcome === "failed" ? null : c.started_at,
      c.duration_seconds ?? 60,
      c.outcome,
    );
  });
  return db;
}

describe("getHeadline — connected calls in the rolling last 7 days", () => {
  it("counts connected calls inside the window and includes the 7-day-ago boundary", () => {
    const db = makeDb([
      { started_at: daysFromNow(-1), outcome: "connected" }, // in window
      { started_at: daysFromNow(-7), outcome: "connected" }, // exactly the lower bound: included
    ]);
    expect(getHeadline(NOW, db).connected_last_7).toBe(2);
  });

  it("EXCLUDES future-dated connected calls (the upper bound matters)", () => {
    const db = makeDb([
      { started_at: daysFromNow(-1), outcome: "connected" }, // counts
      { started_at: daysFromNow(1), outcome: "connected" }, // future — must NOT count
      { started_at: daysFromNow(3), outcome: "connected" }, // future — must NOT count
    ]);
    // Three connected calls exist; only the one in the past 7 days is counted.
    expect(getHeadline(NOW, db).connected_last_7).toBe(1);
  });

  it("counts zero-duration 'misclick' connects (duration is not part of the definition)", () => {
    const db = makeDb([
      { started_at: daysFromNow(-2), outcome: "connected", duration_seconds: 0 },
    ]);
    expect(getHeadline(NOW, db).connected_last_7).toBe(1);
  });

  it("ignores non-connected outcomes", () => {
    const db = makeDb([
      { started_at: daysFromNow(-1), outcome: "voicemail" },
      { started_at: daysFromNow(-1), outcome: "no_answer" },
      { started_at: daysFromNow(-1), outcome: "busy" },
      { started_at: daysFromNow(-1), outcome: "failed", duration_seconds: 0 },
      { started_at: daysFromNow(-1), outcome: "connected" },
    ]);
    expect(getHeadline(NOW, db).connected_last_7).toBe(1);
  });

  it("computes week-over-week against the prior 7 days without double-counting the seam", () => {
    const db = makeDb([
      { started_at: daysFromNow(-1), outcome: "connected" }, // last 7
      { started_at: daysFromNow(-6), outcome: "connected" }, // last 7
      { started_at: daysFromNow(-7), outcome: "connected" }, // last 7 (lower bound)
      { started_at: daysFromNow(-8), outcome: "connected" }, // prior 7
      { started_at: daysFromNow(-13), outcome: "connected" }, // prior 7
    ]);
    const h = getHeadline(NOW, db);
    expect(h.connected_last_7).toBe(3);
    expect(h.connected_prior_7).toBe(2);
    expect(h.delta).toBe(1);
    expect(h.delta_pct).toBeCloseTo(0.5);
  });

  it("reports delta_pct as null when the prior week had zero connects", () => {
    const db = makeDb([{ started_at: daysFromNow(-1), outcome: "connected" }]);
    expect(getHeadline(NOW, db).delta_pct).toBeNull();
  });
});

describe("connect rate (team + scorecard)", () => {
  it("computes connect rate as connected / total within the window", () => {
    const db = makeDb([
      { started_at: daysFromNow(-1), outcome: "connected" },
      { started_at: daysFromNow(-1), outcome: "connected" },
      { started_at: daysFromNow(-1), outcome: "connected" },
      { started_at: daysFromNow(-1), outcome: "voicemail" }, // counts toward total, not connects
      { started_at: daysFromNow(2), outcome: "connected" }, // future — excluded from both
    ]);
    const team = getTeamSummary("Test Team", NOW, db)!;
    expect(team.last_7_days.connected_count).toBe(3);
    expect(team.last_7_days.total_count).toBe(4);
    expect(team.last_7_days.connect_rate).toBeCloseTo(0.75);

    const sc = getAgentScorecard(AGENT, NOW, db)!;
    expect(sc.totals.connect_rate_last_7).toBeCloseTo(0.75);
  });

  it("treats an empty window as a 0 rate, not a divide-by-zero", () => {
    const db = makeDb([{ started_at: daysFromNow(-20), outcome: "connected" }]);
    expect(getTeamSummary("Test Team", NOW, db)!.last_7_days.connect_rate).toBe(0);
  });
});

describe("not-found cases return null (routes turn these into 404s)", () => {
  const db = makeDb([{ started_at: daysFromNow(-1), outcome: "connected" }]);
  it("unknown agent id", () => {
    expect(getAgentScorecard("does-not-exist", NOW, db)).toBeNull();
  });
  it("team with no agents", () => {
    expect(getTeamSummary("No Such Team", NOW, db)).toBeNull();
  });
});

describe("digest/scorecard window sizes", () => {
  const db = makeDb([{ started_at: daysFromNow(-1), outcome: "connected" }]);
  it("weekly digest returns exactly 28 daily entries, oldest first", () => {
    const d = getWeeklyDigest(NOW, db);
    expect(d.data).toHaveLength(28);
    expect(d.data[0].date < d.data[27].date).toBe(true);
  });
  it("scorecard returns exactly 14 daily entries", () => {
    expect(getAgentScorecard(AGENT, NOW, db)!.last_14_days).toHaveLength(14);
  });
});
