import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApplicationModel } from "./internships.model.js";
import { createMongoApplicationRepository } from "./internships.mongo.js";
import { createMongoThreadRepository } from "./internships.thread.mongo.js";

/** Runs against a real MongoDB when MONGODB_TEST_URI is set (CI service container). Skipped otherwise. */
const uri = process.env["MONGODB_TEST_URI"];
const id = (): string => new mongoose.Types.ObjectId().toString();

describe.skipIf(uri === undefined)("application search (integration)", () => {
  beforeAll(async () => {
    mongoose.set("sanitizeFilter", true);
    await mongoose.connect(uri as string, { dbName: `mdl_sprint20_${Date.now()}` });
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it("keeps only the matched applicants, inside the other filters", async () => {
    const [me, other, posting] = [id(), id(), id()];
    for (const userId of [me, other])
      await ApplicationModel.collection.insertOne({
        postingId: new mongoose.Types.ObjectId(posting),
        userId: new mongoose.Types.ObjectId(userId),
        statement: "x",
        status: "submitted",
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    const repo = createMongoApplicationRepository();
    const total = (q: { userIds?: string[]; userId?: string }) =>
      repo.list({ page: 1, pageSize: 10, ...q }).then((p) => p.total);
    expect(await total({})).toBe(2);
    expect(await total({ userIds: [me] })).toBe(1);
    expect(await total({ userIds: [] })).toBe(0);
    expect(await total({ userIds: [me], userId: other })).toBe(0);
  });
});

describe.skipIf(uri === undefined)("messages and CVs (integration)", () => {
  beforeAll(async () => {
    mongoose.set("sanitizeFilter", true);
    await mongoose.connect(uri as string, { dbName: `mdl_sprint21_${Date.now()}` });
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it("returns the CV byte for byte, and removes everything of one person only", async () => {
    const repo = createMongoThreadRepository();
    const [app, otherApp, me, other] = [id(), id(), id(), id()];
    const bytes = Buffer.from("%PDF-1.7\n\x00\xff binary", "latin1");
    const at = new Date();
    for (const [applicationId, userId] of [
      [app, me],
      [otherApp, other],
    ] as const) {
      await repo.putCv(applicationId, userId, Buffer.from("old"), at);
      await repo.putCv(applicationId, userId, bytes, at);
      await repo.add({ applicationId, userId, senderId: userId, fromStaff: false, text: "hi", at });
    }
    const got = await repo.cvData(app);
    expect(Buffer.isBuffer(got) && got.equals(bytes)).toBe(true);
    expect((await repo.cvInfo(app))?.size).toBe(bytes.length);
    expect((await repo.exportFor(me)).messages).toHaveLength(1);
    expect(await repo.removeForUser(me)).toBe(2);
    expect(await repo.cvData(app)).toBeNull();
    expect(await repo.list(app)).toEqual([]);
    expect(await repo.list(otherApp)).toHaveLength(1);
  });
});
