import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LessonFeedbackModel } from "./lessonFeedback.model.js";
import { createMongoLessonFeedbackRepository } from "./lessonFeedback.mongo.js";

/** Runs against a real MongoDB when MONGODB_TEST_URI is set. Query filtering is sanitised as in production. */
const uri = process.env["MONGODB_TEST_URI"];
const id = (): string => new mongoose.Types.ObjectId().toString();

describe.skipIf(uri === undefined)("lesson feedback (integration)", () => {
  beforeAll(async () => {
    mongoose.set("sanitizeFilter", true);
    await mongoose.connect(uri as string, { dbName: `mdl_sprint23_${Date.now()}` });
    await LessonFeedbackModel.init();
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it("keeps one row per learner and lesson, even for simultaneous first answers", async () => {
    const repo = createMongoLessonFeedbackRepository();
    const [userId, courseId, lessonId] = [id(), id(), id()];
    const row = { userId, courseId, lessonId, updatedAt: new Date() };
    await Promise.all([
      repo.save({ ...row, answer: "stuck", note: "a" }),
      repo.save({ ...row, answer: "stuck", note: "a" }),
    ]);
    expect(await repo.listForUser(userId)).toHaveLength(1);
    expect((await repo.recentNotes(courseId, 10)).map((r) => r.note)).toEqual(["a"]);
    await repo.save({ ...row, answer: "yes" });
    expect((await repo.find(userId, lessonId))?.note).toBeUndefined();
    expect(await repo.recentNotes(courseId, 10)).toEqual([]);
    await repo.save({ ...row, userId: id(), answer: "no" });
    expect(await repo.tallies(courseId)).toEqual([{ courseId, lessonId, yes: 1, no: 1, stuck: 0 }]);
    expect(await repo.tallies(id())).toEqual([]);
  });
});
