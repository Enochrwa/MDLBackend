import { describe, expect, it } from "vitest";
import { publicImpact } from "./impact.public.js";
import { computeImpact } from "./impact.rules.js";

const report = computeImpact({
  now: new Date("2026-12-14T00:00:00Z"),
  projects: [
    {
      clientId: "c1",
      stage: "handover",
      status: "active",
      rating: 2,
      wouldRecommend: false,
      issueNotes: 0,
    },
  ],
  courses: { active: 0, completed: 0, withdrawn: 0 },
  certificates: { valid: 0, competencies: [] },
  interns: { accepted: 0, completed: 0, withOutcomes: 0, projectLinks: 0 },
  partners: { prospect: 0, talking: 0, agreement: 0, working: 0, ended: 0 } as never,
  entries: [{ kind: "cost_saved_rwf", amount: 900 }],
  truncated: [],
});

const figures = (answers: number) =>
  new Map(publicImpact(report, answers).sections.flatMap((s) => s.figures.map((f) => [f.key, f])));

describe("public impact figures", () => {
  it("never publishes staff-typed claims", () => {
    expect(figures(10).has("cost_saved")).toBe(false);
    expect(figures(10).has("time_saved")).toBe(false);
  });

  it("keeps a lone client's rating private, and shows it once there are enough answers", () => {
    expect(figures(1).get("satisfaction_avg")?.value).toBeNull();
    expect(figures(1).get("would_recommend")?.value).toBeNull();
    expect(figures(5).get("satisfaction_avg")?.value).toBe(2);
  });

  it("keeps a missing figure empty rather than zero", () => {
    expect(figures(5).get("completion_rate")?.value).toBeNull();
  });

  it("copies only the allowed fields", () => {
    expect(Object.keys(figures(5).get("clients_served") ?? {}).sort()).toEqual(
      ["key", "label", "source", "unit", "value"].sort(),
    );
  });
});
