import type { RateStore } from "../../core/security/rateStore.js";
import type { Mailer } from "../auth/mailer.js";
import { can } from "../auth/permissions.js";
import type { UserRepository } from "../users/users.repository.js";
import { ROLES, isActive } from "../users/users.types.js";
import type { User } from "../users/users.types.js";
import type { ApplicationRepository } from "./internships.repository.js";
import { OPEN_REVIEW_STATUSES } from "./internships.selection.js";
import type { Application } from "./internships.types.js";

export const WAITING_DAYS = 7;
const CLAIM_MS = 7 * 24 * 60 * 60_000;
const MAX_PER_STATUS = 2000;

interface Deps {
  applications: Pick<ApplicationRepository, "list">;
  users: Pick<UserRepository, "list">;
  /** Shared by all instances, so each person is claimed by exactly one of them. */
  store: RateStore;
  mailer: Mailer;
  now?: () => Date;
}

/**
 * At most one mail a week to each reviewer about applications nobody has moved for a week (Sprint 22).
 * It carries counts and a link, never applicant details. Assigned applications count for their reviewers;
 * unassigned ones count for everyone who can review.
 */
export function createReviewReminders({
  applications,
  users,
  store,
  mailer,
  now = () => new Date(),
}: Deps) {
  async function waiting(): Promise<Application[]> {
    const before = now().getTime() - WAITING_DAYS * 86_400_000;
    const out: Application[] = [];
    for (const status of OPEN_REVIEW_STATUSES) {
      for (let page = 1; (page - 1) * 100 < MAX_PER_STATUS; page += 1) {
        const batch = await applications.list({
          status,
          createdBefore: new Date(before),
          sort: "oldest",
          page,
          pageSize: 100,
        });
        out.push(...batch.items);
        if (page * 100 >= batch.total) break;
      }
    }
    // Waiting is counted from the last move, not from the day they applied.
    return out.filter((a) => (a.events.at(-1)?.at ?? a.createdAt).getTime() < before);
  }

  async function reviewers(): Promise<User[]> {
    const found = new Map<string, User>();
    for (const role of ROLES.filter((r) => can([r], "internships:review"))) {
      for (let page = 1; ; page += 1) {
        const batch = await users.list({ role, status: "active", page, pageSize: 100 });
        for (const u of batch.items) found.set(u.id, u);
        if (page * batch.pageSize >= batch.total) break;
      }
    }
    return [...found.values()].filter(
      (u) => isActive(u) && u.deactivatedAt === undefined && u.notifications.reviewDigest !== false,
    );
  }

  return {
    /** Returns how many mails this call sent. */
    async run(): Promise<number> {
      const late = await waiting();
      if (late.length === 0) return 0;
      const people = await reviewers();
      const ids = new Set(people.map((u) => u.id));
      // An application whose reviewers have all lost the role counts as unassigned, so it is not forgotten.
      const activeReviewers = (a: Application) => (a.reviewerIds ?? []).filter((r) => ids.has(r));
      const unassigned = late.filter((a) => activeReviewers(a).length === 0).length;
      let sent = 0;
      for (const user of people) {
        const mine = late.filter((a) => activeReviewers(a).includes(user.id)).length;
        if (mine === 0 && unassigned === 0) continue;
        const claim = await store.hit(`review-reminder:${user.id}`, CLAIM_MS);
        if (claim.hits !== 1) continue;
        await mailer.sendReviewReminder(user.email, { mine, unassigned });
        sent += 1;
      }
      return sent;
    },
  };
}
