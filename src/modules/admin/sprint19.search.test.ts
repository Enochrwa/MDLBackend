/* eslint-disable @typescript-eslint/no-unsafe-member-access -- supertest types response bodies as any */
import { describe, expect, it } from "vitest";
import { CSRF, harness } from "../../testing/harness.js";
import { MAX_SEARCH_PEOPLE } from "./search.js";

/** Sprint 19, S3: searching enrolments, certificates, assignments and feedback. */
const OFFICE = "office-and-productivity";
const LISTS = ["/enrolments", "/certificates", "/assignments", "/feedback"];

async function world() {
  const t = harness({ env: { RATE_LIMIT_LEARNING_PER_MINUTE: "1000" } });
  const course = t.catalogueData.courses.find((c) => c.slug === OFFICE);
  if (course === undefined) throw new Error("no course");
  for (const [email, displayName] of [
    ["aline@example.rw", "Aline Uwase"],
    ["bosco@example.rw", "Bosco (a.*) Nkusi"],
  ] as const) {
    const l = await t.learner(email, { displayName });
    const send = (path: string) => t.api.post(`/api/v1${path}`).set(CSRF).set("Cookie", l.cookie);
    await send(`/courses/${OFFICE}/enrol`).send({});
    await t.api
      .put(`/api/v1/courses/${OFFICE}/lessons/assignment-one-page-report/submission`)
      .set(CSRF)
      .set("Cookie", l.cookie)
      .send({ text: "My report." });
    await send("/feedback").send({
      category: "idea",
      message: "More please",
      path: `/${email[0]}`,
    });
    await t.certificates.create({
      publicId: `${email[0]}`.repeat(22),
      userId: l.id,
      courseId: course.id,
      learnerName: displayName,
      courseTitle: course.title,
      competencies: [],
      issuedAt: new Date(),
    });
  }
  const admin = await t.staff("admin@example.rw", ["admin"]);
  return { t, admin, course };
}

type Staff = Awaited<ReturnType<Awaited<ReturnType<typeof world>>["t"]["staff"]>>;
const total = async (s: Staff, path: string) => {
  const res = await s.get(path);
  expect(res.status, `${path} ${res.text}`).toBe(200);
  return res.body.total as number;
};
const q = (value: string) => `?q=${encodeURIComponent(value)}`;

describe("staff list search", () => {
  it("finds by the start of a name or email, whatever the case, on all four lists", async () => {
    const { admin } = await world();
    for (const list of LISTS) {
      expect(await total(admin, list), list).toBe(2);
      expect(await total(admin, `${list}${q("aline u")}`), list).toBe(1);
      expect(await total(admin, `${list}${q("BOSCO@")}`), list).toBe(1);
      expect(await total(admin, `${list}${q("Uwase")}`), list).toBe(0); // not from the middle
      expect(await total(admin, `${list}${q("   ")}`), list).toBe(2); // blank is no search
    }
  });

  it("treats regular-expression characters as text", async () => {
    const { admin } = await world();
    for (const list of LISTS) {
      for (const hostile of [".*", "^", "(", "[a-z]+", "a|b", "(a+)+$", "\\"])
        expect(await total(admin, `${list}${q(hostile)}`), `${list} ${hostile}`).toBe(0);
      expect(await total(admin, `${list}${q("Bosco (a.*)")}`), list).toBe(1);
    }
  });

  it("finds by course title, and feedback by page path", async () => {
    const { admin, course } = await world();
    const start = course.title.slice(0, 6);
    expect(await total(admin, `/enrolments${q(start)}`)).toBe(2);
    expect(await total(admin, `/certificates${q(start)}`)).toBe(2);
    expect(await total(admin, `/feedback${q("/a")}`)).toBe(1);
  });

  it("combines the search with the other filters", async () => {
    const { admin } = await world();
    expect(await total(admin, `/enrolments${q("aline")}&status=completed`)).toBe(0);
    expect(await total(admin, `/certificates${q("aline")}&status=revoked`)).toBe(0);
    expect(await total(admin, `/assignments${q("aline")}&status=accepted`)).toBe(0);
    expect(await total(admin, `/feedback${q("aline")}&category=bug`)).toBe(0);
  });

  it("keeps an instructor inside their own courses, and does not search emails for them", async () => {
    const { t, admin, course } = await world();
    const ann = await t.staff("ann@example.rw", ["instructor"]);
    expect(await total(ann, `/assignments${q("aline")}`)).toBe(0);
    for (const list of ["/enrolments", "/certificates", "/feedback"])
      expect((await ann.get(`${list}${q("aline")}`)).status, list).toBe(403);
    expect((await admin.put(`/courses/${course.id}/owner`, { ownerId: ann.id })).status).toBe(200);
    expect(await total(ann, "/assignments")).toBe(2);
    expect(await total(ann, `/assignments${q("aline")}`)).toBe(1);
    expect(await total(ann, `/assignments${q("aline@example.rw")}`)).toBe(0);
    expect(await total(admin, `/assignments${q("aline@example.rw")}`)).toBe(1);
  });

  it("refuses unknown filters, long input and a search that matches too many people", async () => {
    const { t, admin } = await world();
    for (const list of LISTS) {
      expect((await admin.get(`${list}?q=a&sort=x`)).status).toBe(400);
      expect((await admin.get(`${list}${q("a".repeat(101))}`)).status).toBe(400);
    }
    const [someone] = [...t.users.all.values()];
    if (someone === undefined) throw new Error("no user");
    for (let i = 0; i <= MAX_SEARCH_PEOPLE; i += 1)
      t.users.all.set(`x${String(i)}`, { ...someone, id: `x${String(i)}`, displayName: "Zed" });
    for (const list of LISTS) {
      const res = await admin.get(`${list}${q("zed")}`);
      expect(res.status, list).toBe(422);
      expect(res.body.error.code).toBe("SEARCH_TOO_BROAD");
    }
  });
});

describe("S2: overdue enquiries in the console", () => {
  it("counts them on the overview, lists and exports only them, and checks access", async () => {
    const { t, admin } = await world();
    for (const fullName of ["Old Enquiry", "New Enquiry"])
      await t.api.post("/api/v1/leads").send({
        kind: "contact",
        fullName,
        email: "x@example.rw",
        message: "Hello there, please reply.",
        consent: true,
        privacyNoticeVersion: "2026-11",
      });
    Object.assign(t.growth.leads.rows[0] ?? {}, {
      createdAt: new Date(Date.now() - 10 * 86_400_000),
    });
    expect((await admin.get("/overview")).body.leads.waitingForReply).toBe(1);
    expect(await total(admin, "/leads?waiting=true")).toBe(1);
    const csv = await admin.get("/export/leads?waiting=true");
    expect(csv.text).toContain("Old Enquiry");
    expect(csv.text).not.toContain("New Enquiry");
    const ann = await t.staff("ann2@example.rw", ["instructor"]);
    expect((await ann.get("/leads?waiting=true")).status).toBe(403);
  });
});
