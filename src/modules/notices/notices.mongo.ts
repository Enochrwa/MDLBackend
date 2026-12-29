import { Types, trusted } from "mongoose";
import { NoticeModel } from "./notices.model.js";
import type { Notice, NoticeKind, NoticeRepository } from "./notices.types.js";

const oid = (id: string): boolean => Types.ObjectId.isValid(id);
const isDup = (e: unknown): boolean =>
  typeof e === "object" && e !== null && "code" in e && e.code === 11000;

interface NoticeDoc {
  _id: { toString(): string };
  userId: { toString(): string };
  kind: NoticeKind;
  dedupeKey: string;
  subject: string;
  path: string;
  createdAt: Date;
  readAt?: Date | null;
}

const toNotice = (d: NoticeDoc): Notice => ({
  id: d._id.toString(),
  userId: d.userId.toString(),
  kind: d.kind,
  dedupeKey: d.dedupeKey,
  subject: d.subject,
  path: d.path,
  createdAt: d.createdAt,
  readAt: d.readAt ?? undefined,
});

export function createMongoNoticeRepository(): NoticeRepository {
  // The TTL monitor runs about once a minute and can lag, so reads apply the cut-off too.
  const live = (userId: string, since: Date) => ({ userId, createdAt: trusted({ $gt: since }) });
  const unread = () => trusted({ $exists: false });
  return {
    async add(input) {
      if (!oid(input.userId)) return false;
      try {
        await NoticeModel.create(input);
        return true;
      } catch (e) {
        if (isDup(e)) return false;
        throw e;
      }
    },
    async list(userId, since, { page, pageSize }) {
      if (!oid(userId)) return { items: [], total: 0, page, pageSize };
      const [docs, total] = await Promise.all([
        NoticeModel.find(live(userId, since))
          .sort({ createdAt: -1, _id: -1 })
          .skip((page - 1) * pageSize)
          .limit(pageSize)
          .lean(),
        NoticeModel.countDocuments(live(userId, since)),
      ]);
      return { items: (docs as unknown as NoticeDoc[]).map(toNotice), total, page, pageSize };
    },
    countUnread: (userId, since) =>
      oid(userId)
        ? NoticeModel.countDocuments({ ...live(userId, since), readAt: unread() })
        : Promise.resolve(0),
    async markRead(userId, id, at) {
      if (!oid(userId) || !oid(id)) return false;
      await NoticeModel.updateOne({ _id: id, userId, readAt: unread() }, { $set: { readAt: at } });
      return (await NoticeModel.exists({ _id: id, userId })) !== null;
    },
    async markAllRead(userId, at) {
      if (!oid(userId)) return;
      await NoticeModel.updateMany({ userId, readAt: unread() }, { $set: { readAt: at } });
    },
    async removeAllForUser(userId) {
      if (!oid(userId)) return 0;
      return (await NoticeModel.deleteMany({ userId })).deletedCount;
    },
  };
}
