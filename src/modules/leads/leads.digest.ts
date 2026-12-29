import type { RateStore } from "../../core/security/rateStore.js";
import type { Mailer } from "../auth/mailer.js";
import { can } from "../auth/permissions.js";
import type { UserRepository } from "../users/users.repository.js";
import { ROLES, isActive } from "../users/users.types.js";
import type { User } from "../users/users.types.js";
import type { LeadAdminRepository } from "./leads.admin.js";
import { digestWindow } from "./leads.times.js";

const CLAIM_MS = 48 * 60 * 60_000;

interface Deps {
  leads: Pick<LeadAdminRepository, "countNewByKind">;
  users: Pick<UserRepository, "list">;
  /** Shared by all instances, so each person is claimed by exactly one of them. */
  store: RateStore;
  mailer: Mailer;
  now?: () => Date;
}

/**
 * Daily "new enquiries" mail to staff who may read leads (Sprint 19, S2): counts by kind and a console link, never
 * anything a visitor typed. Each recipient is claimed before sending, so running it twice, or on two instances,
 * sends one mail. A mail the provider refuses is not retried (the overview still shows what is waiting).
 */
export function createLeadDigest({ leads, users, store, mailer, now = () => new Date() }: Deps) {
  async function recipients(): Promise<User[]> {
    const found = new Map<string, User>();
    for (const role of ROLES.filter((r) => can([r], "leads:read"))) {
      for (let page = 1; ; page += 1) {
        const batch = await users.list({ role, status: "active", page, pageSize: 100 });
        for (const u of batch.items) found.set(u.id, u);
        if (page * batch.pageSize >= batch.total) break;
      }
    }
    return [...found.values()].filter(
      (u) => isActive(u) && u.deactivatedAt === undefined && u.notifications.leadDigest !== false,
    );
  }

  return {
    /** Returns how many mails this call sent. */
    async run(): Promise<number> {
      const window = digestWindow(now());
      if (window === null) return 0;
      const counts = await leads.countNewByKind(window.from, window.to);
      if (Object.values(counts).every((n) => n === 0)) return 0;
      let sent = 0;
      for (const user of await recipients()) {
        const claim = await store.hit(`lead-digest:${window.day}:${user.id}`, CLAIM_MS);
        if (claim.hits !== 1) continue;
        await mailer.sendLeadDigest(user.email, counts);
        sent += 1;
      }
      return sent;
    },
  };
}
