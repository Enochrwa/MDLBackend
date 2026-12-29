import { describe, expect, it } from "vitest";
import { CSRF, harness } from "../../testing/harness.js";

/** Sprint 20: the applications manager (docs/27). */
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
const total = (r: { body: unknown }) => (r.body as { total: number }).total;

describe("A1: finding applications", () => {
  it("searches by the start of a name or email, as text, with the other filters", async () => {
    const w = await world();
    await w.apply("aline@example.rw", "Aline Uwase");
    await w.apply("bosco@example.rw", "Bosco (a.*) Nkusi");
    const find = async (q: string, more = "") =>
      total(await w.admin.get(`${LIST}?q=${encodeURIComponent(q)}${more}`));
    expect(await find("aline")).toBe(1);
    expect(await find("BOSCO@")).toBe(1);
    expect(await find(".*")).toBe(0);
    expect(await find("Bosco (a.*)")).toBe(1);
    expect(await find("")).toBe(2);
    expect(await find("aline", "&status=rejected")).toBe(0);
    expect(await find("aline", `&postingId=${w.posting.id}&sort=oldest`)).toBe(1);
  });

  it("exports exactly what the filters show, and refuses people without access", async () => {
    const w = await world();
    const a = await w.apply("aline@example.rw", "Aline Uwase");
    await w.apply("bosco@example.rw", "Bosco Nkusi");
    const csv = await w.admin.get(`${LIST}/export.csv?q=aline`);
    expect(csv.text).toContain("aline@example.rw");
    expect(csv.text).not.toContain("bosco@example.rw");
    for (const path of [`${LIST}?q=aline`, `${LIST}/export.csv`]) {
      const res = await w.t.api.get(`/api/v1/admin${path}`).set("Cookie", a.cookie);
      expect(res.status, path).toBe(403);
    }
  });
});

describe("A2: moving several at once", () => {
  it("reports each one, so a withdrawn application does not stop the rest", async () => {
    const w = await world();
    const a = await w.apply("aline@example.rw", "Aline Uwase");
    const b = await w.apply("bosco@example.rw", "Bosco Nkusi");
    await b.send("post", `applications/${b.app}/withdraw`);
    const res = await w.admin.post(`${LIST}/bulk-transition`, {
      ids: [a.app, b.app],
      to: "shortlisted",
    });
    expect(res.status).toBe(200);
    expect((res.body as { results: unknown }).results).toEqual([
      { id: a.app, ok: true },
      { id: b.app, ok: false, code: "INVALID_TRANSITION" },
    ]);
  });
});

describe("A3: interviews", () => {
  it("shows the applicant when and where, and tells them when it changes", async () => {
    const w = await world();
    const a = await w.apply("aline@example.rw", "Aline Uwase");
    await w.admin.post(`${LIST}/${a.app}/transition`, { to: "shortlisted" });
    const interview = { at: IN(3), mode: "online", where: "https://meet.example.rw/room" };
    const invited = await w.admin.post(`${LIST}/${a.app}/transition`, {
      to: "interview",
      interview,
    });
    expect(invited.status, JSON.stringify(invited.body)).toBe(200);
    const mails = () =>
      w.t.mailer.sent.filter((m) => m.to === "aline@example.rw" && m.update === "interview").length;
    const before = mails();
    const moved = await w.admin.put(`${LIST}/${a.app}/interview`, { ...interview, at: IN(5) });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const mine = await a.get("applications/me");
    expect(JSON.stringify(mine.body)).toContain("https://meet.example.rw/room");
    expect(mails()).toBe(before + 1);
  });
});

describe("A4: unfinished applications", () => {
  it("lists only the person's own drafts for postings still published", async () => {
    const w = await world();
    const mine = await w.person("aline@example.rw", "Aline Uwase");
    const other = await w.person("bosco@example.rw", "Bosco Nkusi");
    const saved = await mine.send("put", `${w.posting.slug}/draft`, {
      statement: "Half written",
      links: [],
      answers: [],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const items = async (who: typeof mine) =>
      ((await who.get("drafts/me")).body as { items: { slug: string }[] }).items;
    expect((await items(mine)).map((d) => d.slug)).toEqual([w.posting.slug]);
    expect(await items(other)).toEqual([]);
    expect((await w.t.api.get("/api/v1/internships/drafts/me")).status).toBe(401);
    await w.admin.post(`/internships/postings/${w.posting.id}/close`);
    expect(await items(mine)).toEqual([]);
  });
});

const PDF = Buffer.from("%PDF-1.7\n%test\n");
const STAFF = "/api/v1/admin/internships/applications";
const MINE = "/api/v1/internships/applications";

describe("Sprint 21: messages and CVs", () => {
  async function two() {
    const w = await world();
    const a = await w.apply("aline@example.rw", "Aline Uwase");
    const b = await w.apply("bosco@example.rw", "Bosco Nkusi");
    const put = (cookie: string, app: string, data: Buffer) =>
      w.t.api
        .put(`${MINE}/${app}/cv`)
        .set(CSRF)
        .set("Cookie", cookie)
        .set("Content-Type", "application/pdf")
        .send(data);
    const thread = async (who: typeof a) =>
      (await who.get(`applications/${who.app}/thread`)).body as {
        messages: { fromStaff: boolean; text: string }[];
        cv: { size: number } | null;
        canReply: boolean;
      };
    return { ...w, a, b, put, thread };
  }

  it("carries a conversation, flags what waits for staff, and tells the applicant without the text", async () => {
    const w = await two();
    expect(
      (await w.a.send("post", `applications/${w.a.app}/messages`, { text: "Hello" })).status,
    ).toBe(201);
    expect(total(await w.admin.get(`${LIST}?awaiting=true`))).toBe(1);
    const reply = await w.admin.post(`${LIST}/${w.a.app}/messages`, { text: "Secret reply" });
    expect(reply.status).toBe(201);
    expect(total(await w.admin.get(`${LIST}?awaiting=true`))).toBe(0);
    const seen = await w.thread(w.a);
    expect(seen.messages.map((m) => [m.fromStaff, m.text])).toEqual([
      [false, "Hello"],
      [true, "Secret reply"],
    ]);
    expect(JSON.stringify(seen)).not.toContain("admin@example.rw");
    const mail = w.t.mailer.sent.filter((m) => m.update === "message");
    expect(mail.map((m) => m.to)).toEqual(["aline@example.rw"]);
    expect(JSON.stringify(mail)).not.toContain("Secret reply");
    const exported = await w.t.api.get("/api/v1/users/me/export").set("Cookie", w.a.cookie);
    expect(exported.text).toContain("Secret reply");
  });

  it("never lets one applicant read or write another's thread or CV", async () => {
    const w = await two();
    expect((await w.put(w.a.cookie, w.a.app, PDF)).status).toBe(204);
    const other = `${MINE}/${w.a.app}`;
    for (const path of ["thread", "cv"])
      expect((await w.t.api.get(`${other}/${path}`).set("Cookie", w.b.cookie)).status).toBe(404);
    for (const path of ["messages", "reschedule"])
      expect(
        (
          await w.t.api
            .post(`${other}/${path}`)
            .set(CSRF)
            .set("Cookie", w.b.cookie)
            .send({ text: "x" })
        ).status,
      ).toBe(404);
    expect((await w.put(w.b.cookie, w.a.app, PDF)).status).toBe(404);
    expect((await w.t.api.delete(`${other}/cv`).set(CSRF).set("Cookie", w.b.cookie)).status).toBe(
      404,
    );
    expect((await w.t.api.get(`${other}/thread`)).status).toBe(401);
    expect((await w.t.api.get(`${STAFF}/${w.a.app}/cv`).set("Cookie", w.a.cookie)).status).toBe(
      403,
    );
    expect((await w.thread(w.a)).cv?.size).toBe(PDF.length);
  });

  it("takes only a PDF within the size limit, and serves it as a download", async () => {
    const w = await two();
    expect((await w.put(w.a.cookie, w.a.app, Buffer.from("<script>x</script>"))).status).toBe(422);
    const big = Buffer.concat([PDF, Buffer.alloc(2 * 1024 * 1024)]);
    expect((await w.put(w.a.cookie, w.a.app, big)).status).toBe(413);
    expect((await w.put(w.a.cookie, w.a.app, PDF)).status).toBe(204);
    const got = await w.admin.get(`${LIST}/${w.a.app}/cv`);
    expect(got.status).toBe(200);
    expect(got.headers["content-disposition"]).toBe(`attachment; filename="cv-${w.a.app}.pdf"`);
    expect(got.headers["x-content-type-options"]).toBe("nosniff");
    await w.t.api.delete(`${MINE}/${w.a.app}/cv`).set(CSRF).set("Cookie", w.a.cookie);
    expect((await w.admin.get(`${LIST}/${w.a.app}/cv`)).status).toBe(404);
  });

  it("gives under-18s no free-text channel, only a fixed request to move an interview", async () => {
    const w = await world();
    const kid = await w.apply("kid@example.rw", "Kevin Young", {
      under18: true,
      guardian: { name: "A Parent", relationship: "Mother", contact: "0780000000" },
    });
    const path = `applications/${kid.app}`;
    expect((await kid.send("post", `${path}/messages`, { text: "hi" })).status).toBe(403);
    expect((await w.admin.post(`${LIST}/${kid.app}/messages`, { text: "hi" })).status).toBe(403);
    await w.admin.post(`${LIST}/${kid.app}/transition`, { to: "shortlisted" });
    await w.admin.post(`${LIST}/${kid.app}/transition`, { to: "interview" });
    expect((await kid.send("post", `${path}/reschedule`, { text: "my number" })).status).toBe(403);
    expect((await kid.send("post", `${path}/reschedule`, {})).status).toBe(201);
    expect(total(await w.admin.get(`${LIST}?awaiting=true`))).toBe(1);
  });

  it("stops at the message limit and once the application is closed", async () => {
    const w = await two();
    const say = () => w.a.send("post", `applications/${w.a.app}/messages`, { text: "again" });
    for (let i = 0; i < 30; i += 1) expect((await say()).status).toBe(201);
    expect((await say()).status).toBe(429);
    expect((await w.a.send("post", `applications/${w.a.app}/reschedule`, {})).status).toBe(409);
    await w.b.send("post", `applications/${w.b.app}/withdraw`);
    expect((await w.b.send("post", `applications/${w.b.app}/messages`, { text: "x" })).status).toBe(
      409,
    );
    expect((await w.admin.post(`${LIST}/${w.b.app}/messages`, { text: "x" })).status).toBe(409);
    expect((await w.put(w.b.cookie, w.b.app, PDF)).status).toBe(409);
  });
});
