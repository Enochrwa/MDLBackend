import { describe, expect, it } from "vitest";
import { memoryNotices } from "../../testing/memory.notices.js";
import type { User } from "../users/users.types.js";
import { createNoticesService } from "./notices.service.js";
import { NOTICE_TTL_SECONDS } from "./notices.types.js";

/** Service-level rules (Sprint 18, U4): no HTTP or password hashing. */
function setup() {
  const repo = memoryNotices();
  let at = new Date("2027-03-10T10:00:00Z");
  const people = new Map<string, Partial<User>>(
    ["a", "b", "off"].map((id) => [
      id,
      {
        id,
        emailVerifiedAt: new Date(0),
        ageBracket: "16_plus",
        notifications: { email: false, inApp: id !== "off", push: false },
      },
    ]),
  );
  const service = createNoticesService({
    notices: repo,
    users: { findById: (id) => Promise.resolve((people.get(id) as User | undefined) ?? null) },
    now: () => at,
  });
  const later = (seconds: number) => {
    at = new Date(at.getTime() + seconds * 1000);
  };
  return { repo, service, later };
}

const event = (occurrence: string) => ({
  kind: "assignment_accepted" as const,
  occurrence,
  subject: "One page report",
  path: "/courses/x/learn/y",
});
const first = { page: 1, pageSize: 20 };

describe("in-app notices", () => {
  it("makes one notice per event, even when it happens twice at once", async () => {
    const { service } = setup();
    await Promise.all([service.send("a", event("s1:1")), service.send("a", event("s1:1"))]);
    await service.send("a", event("s1:2"));
    const res = await service.list("a", first);
    expect(res.total).toBe(2);
    expect(res.unread).toBe(2);
  });

  it("follows the In the app switch and ignores the Email switch", async () => {
    const { service } = setup();
    await service.send("off", event("s1:1"));
    await service.send("a", event("s1:1"));
    expect(await service.unreadCount("off")).toBe(0);
    expect(await service.unreadCount("a")).toBe(1);
  });

  it("lets a person read only their own", async () => {
    const { service } = setup();
    await service.send("a", event("s1:1"));
    const id = (await service.list("a", first)).items[0]!.id;
    expect((await service.list("b", first)).total).toBe(0);
    await expect(service.markRead("b", id)).rejects.toMatchObject({ status: 404 });
    await service.markAllRead("b");
    expect(await service.unreadCount("a")).toBe(1);
    await service.markRead("a", id);
    await service.markRead("a", id);
    expect(await service.unreadCount("a")).toBe(0);
  });

  it("stops showing a notice after 90 days", async () => {
    const { service, later } = setup();
    await service.send("a", event("s1:1"));
    later(NOTICE_TTL_SECONDS + 1);
    expect((await service.list("a", first)).total).toBe(0);
    expect(await service.unreadCount("a")).toBe(0);
  });

  it("exports without ids and never throws when saving fails", async () => {
    const { repo, service } = setup();
    await service.send("a", event("s1:1"));
    expect(await service.exportFor("a")).toEqual([
      {
        kind: "assignment_accepted",
        subject: "One page report",
        createdAt: expect.any(String) as string,
      },
    ]);
    repo.add = () => Promise.reject(new Error("db down"));
    await expect(service.send("a", event("s2:1"))).resolves.toBeUndefined();
  });
});
