import { describe, expect, it } from "vitest";
import { createReviewReminders } from "./internships.reminders.js";

const NOW = new Date("2027-03-15T09:00:00Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

const app = (days: number, reviewerIds: string[] = []) => ({
  status: "submitted",
  createdAt: ago(days),
  events: [],
  reviewerIds,
});
const person = (id: string, extra: object = {}) => ({
  id,
  email: `${id}@example.rw`,
  status: "active",
  roles: ["support"],
  emailVerifiedAt: ago(100),
  notifications: {},
  ...extra,
});

function setup(apps: object[], people: ReturnType<typeof person>[]) {
  const sent: { to: string; counts: object }[] = [];
  const claims = new Map<string, number>();
  const reminders = createReviewReminders({
    applications: {
      list: ({ status }) =>
        Promise.resolve({
          items: (status === "submitted" ? apps : []) as never,
          total: status === "submitted" ? apps.length : 0,
          page: 1,
          pageSize: 100,
        }),
    },
    users: {
      list: ({ role }) => {
        const items = people.filter((p) => p.roles.includes(role ?? ""));
        return Promise.resolve({
          items: items as never,
          total: items.length,
          page: 1,
          pageSize: 100,
        });
      },
    },
    store: {
      hit: (key: string) => {
        const hits = (claims.get(key) ?? 0) + 1;
        claims.set(key, hits);
        return Promise.resolve({ hits, resetAt: NOW });
      },
    } as never,
    mailer: {
      sendReviewReminder: (to: string, counts: object) => {
        sent.push({ to, counts });
        return Promise.resolve();
      },
    } as never,
    now: () => NOW,
  });
  return { reminders, sent };
}

describe("review reminders", () => {
  it("counts own and unassigned, once per person, respecting the switch", async () => {
    const s = setup(
      [app(10, ["r1"]), app(10), app(2)],
      [person("r1"), person("r2"), person("off", { notifications: { reviewDigest: false } })],
    );
    expect(await s.reminders.run()).toBe(2);
    expect(await s.reminders.run()).toBe(0);
    expect(s.sent).toContainEqual({ to: "r1@example.rw", counts: { mine: 1, unassigned: 1 } });
    expect(s.sent).toContainEqual({ to: "r2@example.rw", counts: { mine: 0, unassigned: 1 } });
  });

  it("sends nothing when nothing is late", async () => {
    const s = setup([app(2)], [person("r1")]);
    expect(await s.reminders.run()).toBe(0);
  });
});
