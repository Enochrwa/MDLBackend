import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NoticeModel } from "./notices.model.js";
import { createMongoNoticeRepository } from "./notices.mongo.js";
import { NOTICE_TTL_SECONDS } from "./notices.types.js";

/** Runs against a real MongoDB when MONGODB_TEST_URI is set (CI service container). Skipped otherwise. */
const uri = process.env["MONGODB_TEST_URI"];
const id = (): string => new mongoose.Types.ObjectId().toString();

describe.skipIf(uri === undefined)("notices repository (integration)", () => {
  beforeAll(async () => {
    mongoose.set("sanitizeFilter", true);
    await mongoose.connect(uri as string, { dbName: `mdl_sprint18_${Date.now()}` });
    await NoticeModel.syncIndexes();
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it("keeps one notice per event, scopes reads to the owner and expires by TTL", async () => {
    const repo = createMongoNoticeRepository();
    const [mine, theirs] = [id(), id()];
    const now = new Date();
    const since = new Date(now.getTime() - 1000);
    const notice = {
      userId: mine,
      kind: "quiz_reopened" as const,
      dedupeKey: "quiz_reopened:l:1",
      subject: "Quiz",
      path: "/learning",
      createdAt: now,
    };
    const added = await Promise.all([repo.add(notice), repo.add(notice)]);
    expect(added.filter(Boolean)).toHaveLength(1);
    const page = await repo.list(mine, since, { page: 1, pageSize: 10 });
    expect(page.total).toBe(1);
    expect(await repo.markRead(theirs, page.items[0]!.id, now)).toBe(false);
    expect(await repo.countUnread(mine, since)).toBe(1);
    expect(await repo.markRead(mine, page.items[0]!.id, now)).toBe(true);
    expect(await repo.countUnread(mine, since)).toBe(0);

    const indexes = await NoticeModel.collection.indexes();
    expect(indexes.some((i) => i.expireAfterSeconds === NOTICE_TTL_SECONDS)).toBe(true);
    expect(await repo.removeAllForUser(mine)).toBe(1);
  });
});
