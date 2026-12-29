import { notFound } from "../../core/errors.js";
import type { Logger } from "../../core/logger.js";
import type { PageRequest } from "../../core/page.js";
import { isActive } from "../users/users.types.js";
import type { UserRepository } from "../users/users.repository.js";
import { NOTICE_TTL_SECONDS } from "./notices.types.js";
import type { Notice, NoticeKind, NoticeRepository } from "./notices.types.js";

export interface NoticeInput {
  kind: NoticeKind;
  /** Which occurrence of the event this is, e.g. "<submissionId>:<revision>". */
  occurrence: string;
  subject: string;
  path: string;
}

/** What the services that cause events need: tell this person, and never fail because of it. */
export interface NoticeSink {
  send(userId: string, notice: NoticeInput): Promise<void>;
}

export interface NoticeDto {
  id: string;
  kind: NoticeKind;
  subject: string;
  path: string;
  createdAt: string;
  read: boolean;
}

const toDto = (n: Notice): NoticeDto => ({
  id: n.id,
  kind: n.kind,
  subject: n.subject,
  path: n.path,
  createdAt: n.createdAt.toISOString(),
  read: n.readAt !== undefined,
});

export function createNoticesService(deps: {
  notices: NoticeRepository;
  users: Pick<UserRepository, "findById">;
  logger?: Pick<Logger, "warn">;
  now?: () => Date;
}) {
  const { notices } = deps;
  const now = deps.now ?? ((): Date => new Date());
  const since = (): Date => new Date(now().getTime() - NOTICE_TTL_SECONDS * 1000);

  return {
    /** Respects the "In the app" switch. The Email switch is separate and does not matter here. */
    async send(userId: string, notice: NoticeInput): Promise<void> {
      try {
        const user = await deps.users.findById(userId);
        if (user === null || !isActive(user) || !user.notifications.inApp) return;
        await notices.add({
          userId,
          kind: notice.kind,
          dedupeKey: `${notice.kind}:${notice.occurrence}`,
          subject: notice.subject.slice(0, 200),
          path: notice.path,
          createdAt: now(),
        });
      } catch (err) {
        // The decision that caused this is already saved; a notice must not undo or fail it.
        deps.logger?.warn({ err, kind: notice.kind }, "notice not saved");
      }
    },

    async list(userId: string, page: PageRequest) {
      const [found, unread] = await Promise.all([
        notices.list(userId, since(), page),
        notices.countUnread(userId, since()),
      ]);
      return { ...found, items: found.items.map(toDto), unread };
    },

    unreadCount: (userId: string): Promise<number> => notices.countUnread(userId, since()),

    /** Someone else's notice answers "not found", the same as one that does not exist. */
    async markRead(userId: string, id: string): Promise<void> {
      if (!(await notices.markRead(userId, id, now()))) throw notFound();
    },

    markAllRead: (userId: string): Promise<void> => notices.markAllRead(userId, now()),

    async exportFor(userId: string) {
      const all = await notices.list(userId, since(), { page: 1, pageSize: 10_000 });
      return all.items.map((n) => ({
        kind: n.kind,
        subject: n.subject,
        createdAt: n.createdAt.toISOString(),
        ...(n.readAt === undefined ? {} : { readAt: n.readAt.toISOString() }),
      }));
    },
  };
}

export type NoticesService = ReturnType<typeof createNoticesService>;
