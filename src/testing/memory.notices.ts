import { randomUUID } from "node:crypto";
import { paginate } from "../core/page.js";
import type { Notice, NoticeRepository } from "../modules/notices/notices.types.js";

/** In-memory fake with the same contract as the Mongo repository (one notice per person and event). */
export function memoryNotices(): NoticeRepository & { all: Notice[] } {
  const all: Notice[] = [];
  const live = (userId: string, since: Date): Notice[] =>
    all.filter((n) => n.userId === userId && n.createdAt > since);
  return {
    all,
    add(input) {
      if (all.some((n) => n.userId === input.userId && n.dedupeKey === input.dedupeKey))
        return Promise.resolve(false);
      all.push({ ...input, id: randomUUID() });
      return Promise.resolve(true);
    },
    list(userId, since, page) {
      // Added later means newer when two share a time.
      const rows = live(userId, since)
        .reverse()
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return Promise.resolve(paginate(rows, page));
    },
    countUnread: (userId, since) =>
      Promise.resolve(live(userId, since).filter((n) => n.readAt === undefined).length),
    markRead(userId, id, at) {
      const found = all.find((n) => n.id === id && n.userId === userId);
      if (found === undefined) return Promise.resolve(false);
      found.readAt ??= at;
      return Promise.resolve(true);
    },
    markAllRead(userId, at) {
      for (const n of all) if (n.userId === userId) n.readAt ??= at;
      return Promise.resolve();
    },
    removeAllForUser(userId) {
      const keep = all.filter((n) => n.userId !== userId);
      const removed = all.length - keep.length;
      all.splice(0, all.length, ...keep);
      return Promise.resolve(removed);
    },
  };
}
