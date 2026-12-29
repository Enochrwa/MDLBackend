import { describe, expect, it } from "vitest";
import { CSRF, harness } from "../../testing/harness.js";

/** Sprint 22: running a selection round (docs/27, ADR 0026). */
const DAY = 86_400_000;
const IN = (days: number): string => new Date(Date.now() + days * DAY).toISOString();

async function world() {
  const t = harness({ env: { RATE_LIMIT_LEARNING_PER_MINUTE: "1000" } });
  const admin = await t.staff("admin@example.rw");
  const sup = await t.learner("sup@example.rw");
  t.setRoles("sup@example.rw", ["supervisor"]);
  const created = await admin.post("/internships/postings", {
    title: "Web development intern",
    department: "software_web",
    summary: "Build real features with our engineers.",
    description: "Work on the MDL platform with a supervisor and learn code review in a team.",
    requirements: ["Basic HTML"],
    learningGoals: ["Ship a feature"],
    mode: "hybrid",
    location: "Kigali",
    durationWeeks: 8,
    hoursPerWeek: 20,
    compensation: "unpaid",
    compensationNote: "",
    minAge: 16,
    slots: 2,
    supervisorIds: [sup.id],
    criteria: [
      { id: "skills", label: "Skills" },
      { id: "motivation", label: "Motivation" },
    ],
    closesAt: IN(30),
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const posting = (created.body as { posting: { id: string; slug: string } }).posting;
  await admin.post(`/internships/postings/${posting.id}/publish`);

  const person = async (email: string, displayName: string) => {
    const l = await t.learner(email, { displayName });
    const send = (method: "post" | "put", path: string, body: object = {}) =>
      t.api[method](`/api/v1/internships/${path}`).set(CSRF).set("Cookie", l.cookie).send(body);
    const get = (path: string) => t.api.get(`/api/v1/internships/${path}`).set("Cookie", l.cookie);
    return { ...l, send, get };
  };
  const apply = async (email: string, name: string, extra: object = {}) => {
    const who = await person(email, name);
    const res = await who.send("post", `${posting.slug}/apply`, {
      statement: "I have built two small web apps and want supervised practice with a team.",
      links: [],
      under18: false,
      consent: true,
      privacyNoticeVersion: "2026-11",
      ...extra,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return { ...who, app: (res.body as { application: { id: string } }).application.id };
  };
  return { t, admin, posting, person, apply };
}

const LIST = "/internships/applications";
type View = {
  application: {
    reviewerIds: string[];
    tags: string[];
    scoring: { hidden: boolean; others: unknown[]; average?: number; count: number };
  };
};
const card = (a: number, b: number) => ({
  scores: [
    { criterionId: "skills", score: a },
    { criterionId: "motivation", score: b },
  ],
});
const total = (r: { body: unknown }) => (r.body as { total: number }).total;

async function round() {
  const w = await world();
  const second = await w.t.staff("support@example.rw", ["support"]);
  const a = await w.apply("aline@example.rw", "Aline Uwase");
  const b = await w.apply("bosco@example.rw", "Bosco Nkusi");
  return { ...w, second, a, b };
}

describe("reviewers and tags", () => {
  it("assigns only people who may review, and filters by reviewer and tag", async () => {
    const w = await round();
    const at = `${LIST}/${w.a.app}`;
    const bad = await w.admin.put(`${at}/reviewers`, { reviewerIds: [w.b.id] });
    expect(bad.status).toBe(422);
    const ok = await w.admin.put(`${at}/reviewers`, { reviewerIds: [w.second.id] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    await w.admin.put(`${at}/tags`, { tags: [" Strong  Fit ", "strong fit"] });
    expect(((await w.admin.get(at)).body as View).application.tags).toEqual(["strong fit"]);
    expect(total(await w.second.get(`${LIST}?reviewer=me`))).toBe(1);
    expect(total(await w.admin.get(`${LIST}?reviewer=none`))).toBe(1);
    expect(total(await w.admin.get(`${LIST}?tag=Strong%20Fit`))).toBe(1);
  });

  it("adds to many at once without removing what was there, and reports failures", async () => {
    const w = await round();
    await w.admin.put(`${LIST}/${w.a.app}/tags`, { tags: ["first"] });
    const res = await w.admin.post(`${LIST}/bulk-organise`, {
      ids: [w.a.app, w.b.app, "000000000000000000000000"],
      addTags: ["round 1"],
    });
    expect(res.body).toMatchObject({ done: 2, failed: 1 });
    const view = (await w.admin.get(`${LIST}/${w.a.app}`)).body as View;
    expect(view.application.tags).toEqual(["first", "round 1"]);
  });
});

describe("shared scoring", () => {
  it("hides colleagues' scores until you have given your own", async () => {
    const w = await round();
    const at = `${LIST}/${w.a.app}`;
    expect((await w.admin.put(`${at}/scorecard`, card(5, 4))).status).toBe(200);
    const before = ((await w.second.get(at)).body as View).application.scoring;
    expect(before).toMatchObject({ hidden: true, others: [], count: 1 });
    expect(before.average).toBeUndefined();
    const after = ((await w.second.put(`${at}/scorecard`, card(3, 2))).body as View).application;
    expect(after.scoring).toMatchObject({ hidden: false, average: 3.5, count: 2 });
    expect(after.scoring.others).toHaveLength(1);
  });

  it("refuses partial, repeated or unknown criteria", async () => {
    const w = await round();
    const at = `${LIST}/${w.a.app}/scorecard`;
    const one = { criterionId: "skills", score: 3 };
    for (const scores of [[one], [one, one], [one, { criterionId: "nope", score: 3 }]]) {
      expect((await w.admin.put(at, { scores })).status).toBe(422);
    }
    expect((await w.admin.put(at, card(6, 1))).status).toBeGreaterThanOrEqual(400);
  });

  it("never reaches the applicant, and applicants cannot use the staff routes", async () => {
    const w = await round();
    await w.admin.put(`${LIST}/${w.a.app}/tags`, { tags: ["secret-tag"] });
    await w.admin.put(`${LIST}/${w.a.app}/scorecard`, card(1, 1));
    const own = await w.a.get(`applications/${w.a.app}`);
    expect(JSON.stringify(own.body)).not.toMatch(/secret-tag|scoring|reviewerIds|criteria/);
    const posting = await w.a.get(w.posting.slug);
    expect(JSON.stringify(posting.body)).not.toContain("criteria");
    const attack = await w.t.api
      .put(`/api/v1/admin${LIST}/${w.a.app}/scorecard`)
      .set(CSRF)
      .set("Cookie", w.a.cookie)
      .send(card(5, 5));
    expect(attack.status).toBe(403);
  });
});

describe("funnel", () => {
  it("counts stages reached from history and times the decision", async () => {
    const w = await round();
    await w.admin.post(`${LIST}/${w.a.app}/transition`, { to: "shortlisted" });
    await w.admin.post(`${LIST}/${w.a.app}/transition`, { to: "rejected" });
    const res = await w.admin.get(`/internships/postings/${w.posting.id}/funnel`);
    expect(res.body).toMatchObject({ total: 2, rejected: 1, decided: 1 });
    const reached = (res.body as { reached: { stage: string; count: number }[] }).reached;
    expect(reached.find((r) => r.stage === "shortlisted")?.count).toBe(1);
  });
});
