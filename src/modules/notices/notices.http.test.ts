/* eslint-disable @typescript-eslint/no-unsafe-member-access -- supertest types response bodies as any */
import { describe, expect, it } from "vitest";
import { CSRF, harness } from "../../testing/harness.js";

/** Sprint 18 over HTTP: events make notices, and each person sees only their own. */
const OFFICE = "office-and-productivity";

async function reviewed(inApp = true) {
  const t = harness({ env: { RATE_LIMIT_LEARNING_PER_MINUTE: "1000" } });
  const l = await t.learner("a@example.rw");
  const get = (path: string, cookie = l.cookie) =>
    t.api.get(`/api/v1${path}`).set("Cookie", cookie);
  const post = (path: string, cookie = l.cookie) =>
    t.api.post(`/api/v1${path}`).set(CSRF).set("Cookie", cookie).send({});
  await post(`/courses/${OFFICE}/enrol`);
  await t.api
    .put(`/api/v1/courses/${OFFICE}/lessons/assignment-one-page-report/submission`)
    .set(CSRF)
    .set("Cookie", l.cookie)
    .send({ text: "My report." });
  if (!inApp)
    await t.api
      .put("/api/v1/users/me/notifications")
      .set(CSRF)
      .set("Cookie", l.cookie)
      .send({ inApp: false });
  const staff = await t.staff("e@example.rw", ["editor"]);
  const id = (await staff.get("/assignments")).body.items[0].id as string;
  expect(
    (
      await staff.post(`/assignments/${id}/review`, {
        decision: "needs_revision",
        feedback: "Add a heading.",
      })
    ).status,
  ).toBe(204);
  return { t, get, post };
}

describe("notices over HTTP", () => {
  it("tells the learner about a review and lists it under attention", async () => {
    const { get, post } = await reviewed();
    const list = await get("/notices");
    expect(list.body).toMatchObject({ total: 1, unread: 1 });
    expect(list.body.items[0]).toMatchObject({ kind: "assignment_revision", read: false });
    expect(JSON.stringify(list.body)).not.toContain("Add a heading");
    const learning = await get("/learning");
    expect(learning.body.attention).toMatchObject([{ type: "revision" }]);
    expect((await post(`/notices/${String(list.body.items[0].id)}/read`)).status).toBe(204);
    expect((await get("/notices/unread-count")).body).toEqual({ unread: 0 });
    const exported = await get("/users/me/export");
    expect(exported.body.learning.notices).toHaveLength(1);
  });

  it("hides another person's notices and needs a sign-in", async () => {
    const { t, get, post } = await reviewed();
    const id = (await get("/notices")).body.items[0].id as string;
    const other = await t.learner("b@example.rw");
    expect((await get("/notices", other.cookie)).body.total).toBe(0);
    expect((await post(`/notices/${id}/read`, other.cookie)).status).toBe(404);
    expect((await t.api.get("/api/v1/notices")).status).toBe(401);
  });

  it("writes nothing when the In the app switch is off", async () => {
    const { get } = await reviewed(false);
    expect((await get("/notices")).body.total).toBe(0);
  });
});
