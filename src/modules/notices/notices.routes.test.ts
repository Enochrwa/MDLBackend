import express from "express";
import type { RequestHandler } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { errorHandler } from "../../core/http/errorHandler.js";
import { requestId } from "../../core/http/requestId.js";
import { memoryNotices } from "../../testing/memory.notices.js";
import type { AuthService } from "../auth/auth.service.js";
import type { User } from "../users/users.types.js";
import { createNoticesRouter } from "./notices.routes.js";
import { createNoticesService } from "./notices.service.js";

/**
 * The HTTP rules with the session lookup faked, so no password is hashed. Signing in for real is covered by
 * notices.http.test.ts.
 */
const COOKIE = { name: "sid" } as Parameters<typeof createNoticesRouter>[0]["cookie"];
const tokenFor = (id: string): string => id.repeat(24);

async function setup() {
  const person = (id: string) =>
    ({
      id,
      emailVerifiedAt: new Date(0),
      ageBracket: "16_plus",
      notifications: { email: true, inApp: true, push: false },
    }) as unknown as User;
  const notices = createNoticesService({
    notices: memoryNotices(),
    users: { findById: (id) => Promise.resolve(person(id)) },
  });
  await notices.send("a", {
    kind: "certificate_issued",
    occurrence: "1",
    subject: "Web",
    path: "/learning",
  });
  const auth = {
    authenticate: (token: string) => Promise.resolve({ user: person(token.charAt(0)) }),
  } as unknown as AuthService;
  const pass: RequestHandler = (_req, _res, next) => next();
  const app = express();
  app.use(requestId);
  // The error handler records refused access on the request logger.
  app.use((req, _res, next) => {
    req.log = { warn() {}, error() {} } as unknown as typeof req.log;
    next();
  });
  app.use(createNoticesRouter({ auth, cookie: COOKIE, notices, writeLimiter: pass }));
  app.use(errorHandler);
  const as = (id: string) => ({
    get: (path: string) =>
      request(app)
        .get(path)
        .set("Cookie", `sid=${tokenFor(id)}`),
    post: (path: string) =>
      request(app)
        .post(path)
        .set("Cookie", `sid=${tokenFor(id)}`)
        .set("X-Requested-With", "mdl-web"),
  });
  return { app, as };
}

describe("notices routes", () => {
  it("needs a session, and the CSRF header to change anything", async () => {
    const { app } = await setup();
    await request(app).get("/notices").expect(401);
    await request(app).get("/notices/unread-count").expect(401);
    await request(app)
      .post("/notices/read-all")
      .set("Cookie", `sid=${tokenFor("a")}`)
      .expect(403);
  });

  it("shows and changes only the caller's own notices", async () => {
    const { as } = await setup();
    const mine = await as("a").get("/notices").expect(200);
    const id = (mine.body as { items: { id: string }[] }).items[0]!.id;
    expect((await as("b").get("/notices").expect(200)).body).toMatchObject({ total: 0 });
    await as("b").post(`/notices/${id}/read`).expect(404);
    expect((await as("a").get("/notices/unread-count")).body).toEqual({ unread: 1 });
    await as("a").post(`/notices/${id}/read`).expect(204);
    expect((await as("a").get("/notices/unread-count")).body).toEqual({ unread: 0 });
  });

  it("refuses unknown or oversized paging", async () => {
    const { as } = await setup();
    await as("a").get("/notices?page=0").expect(400);
    await as("a").get("/notices?pageSize=1000").expect(400);
    await as("a").get("/notices?userId=b").expect(400);
  });
});
