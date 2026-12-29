import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMongoLeadAdminRepository } from "../leads/leads.admin.js";
import { LeadModel } from "../leads/leads.model.js";
import { ApplicationModel } from "./internships.model.js";
import { createMongoApplicationRepository } from "./internships.mongo.js";

/** Runs against a real MongoDB when MONGODB_TEST_URI is set. Query filtering is sanitised as in production. */
const uri = process.env["MONGODB_TEST_URI"];
const id = (): string => new mongoose.Types.ObjectId().toString();

describe.skipIf(uri === undefined)("selection round (integration)", () => {
  beforeAll(async () => {
    mongoose.set("sanitizeFilter", true);
    await mongoose.connect(uri as string, { dbName: `mdl_sprint22_${Date.now()}` });
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it("filters by reviewer and tag, and keeps one scorecard per reviewer", async () => {
    const repo = createMongoApplicationRepository();
    const appId = new mongoose.Types.ObjectId();
    await ApplicationModel.collection.insertOne({
      _id: appId,
      postingId: new mongoose.Types.ObjectId(),
      userId: new mongoose.Types.ObjectId(),
      statement: "x",
      status: "submitted",
      createdAt: new Date(),
    });
    const [app, me] = [appId.toString(), id()];
    const count = (q: { reviewer?: string; tag?: string }) =>
      repo.list({ page: 1, pageSize: 10, ...q }).then((p) => p.total);
    expect(await count({ reviewer: "none" })).toBe(1);
    await repo.setSelection(app, { reviewerIds: [me], tags: ["fit"] }, new Date());
    expect(await count({ reviewer: "none" })).toBe(0);
    expect(await count({ reviewer: me })).toBe(1);
    expect(await count({ tag: "fit" })).toBe(1);
    const card = (score: number) => ({
      by: me,
      at: new Date(),
      scores: [{ criterionId: "skills", score }],
    });
    await repo.setScorecard(app, card(2), new Date());
    const saved = await repo.setScorecard(app, card(4), new Date());
    expect(saved?.scorecards).toHaveLength(1);
    expect((await repo.findById(app))?.score).toBe(4);
    // Saves at the same moment: one card per person, and an average that includes all of them.
    const other = id();
    const as = (by: string, score: number) =>
      repo.setScorecard(app, { ...card(score), by }, new Date());
    await Promise.all([as(me, 5), as(me, 5), as(other, 2)]);
    const after = await repo.findById(app);
    expect(after?.scorecards).toHaveLength(2);
    expect(after?.score).toBe(3.5);
  });

  it("lists old and new careers enquiries together", async () => {
    const base = { status: "new", createdAt: new Date() };
    await LeadModel.collection.insertMany([
      { ...base, kind: "career_application", fullName: "New", message: "hello" },
      { ...base, kind: "contact", fullName: "Old", message: "Career interest: Design" },
      { ...base, kind: "contact", fullName: "Other", message: "A question" },
    ]);
    const page = await createMongoLeadAdminRepository().list({
      page: 1,
      pageSize: 10,
      kind: "career_application",
    });
    expect(page.items.map((l) => l.fullName).sort()).toEqual(["New", "Old"]);
  });
});
