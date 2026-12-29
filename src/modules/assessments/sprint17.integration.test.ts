import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMongoExtras } from "../internships/internships.extras.mongo.js";
import { AlertDeliveryModel, AlertModel } from "../internships/internships.extras.model.js";
import { createMongoQuizAttemptRepository } from "./assessments.mongo.js";
import { QuizAttemptModel, QuizGrantModel } from "./assessments.model.js";

/** Runs against a real MongoDB when MONGODB_TEST_URI is set (CI service container). Skipped otherwise. */
const uri = process.env["MONGODB_TEST_URI"];
const id = (): string => new mongoose.Types.ObjectId().toString();
const now = new Date("2027-01-12T10:00:00Z");

describe.skipIf(uri === undefined)("Sprint 17 repositories (integration)", () => {
  beforeAll(async () => {
    mongoose.set("sanitizeFilter", true);
    await mongoose.connect(uri as string, { dbName: `mdl_sprint17_${Date.now()}` });
    for (const m of [QuizAttemptModel, QuizGrantModel, AlertModel, AlertDeliveryModel])
      await m.syncIndexes();
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it("lists only never-passed quizzes, scoped to courses, and gives each grant number once", async () => {
    const repo = createMongoQuizAttemptRepository();
    const [userId, otherUser, courseId, otherCourse, lessonId, staff] = [
      id(),
      id(),
      id(),
      id(),
      id(),
      id(),
    ];
    const attempt = (u: string, course: string, n: number, passed: boolean) =>
      repo.create({
        userId: u,
        courseId: course,
        lessonId,
        attemptNumber: n,
        idempotencyKey: `key-${u.slice(-6)}-${String(n)}`,
        answers: {},
        scorePercent: passed ? 90 : n * 10,
        passed,
        incorrectQuestionIds: [],
        submittedAt: now,
      });
    await attempt(userId, courseId, 1, false);
    await attempt(userId, courseId, 2, false);
    await attempt(otherUser, otherCourse, 1, false);
    await attempt(otherUser, otherCourse, 2, true);

    expect(await repo.listFailed({})).toMatchObject([
      { userId, courseId, lessonId, used: 2, bestScorePercent: 20 },
    ]);
    expect(await repo.listFailed({ courseIds: [otherCourse] })).toHaveLength(0);
    expect(await repo.listFailed({ courseIds: [] })).toHaveLength(0);

    const grant = {
      userId,
      courseId,
      lessonId,
      grantNumber: 1,
      reason: "Studied again",
      grantedBy: staff,
      grantedAt: now,
      opensAt: now,
    };
    const both = await Promise.all([repo.addGrant(grant), repo.addGrant(grant)]);
    expect(both.filter((g) => g !== null)).toHaveLength(1);
    expect(await repo.listGrants(userId, lessonId)).toHaveLength(1);
    expect(await repo.countGrants({ courseIds: [courseId] })).toEqual(
      new Map([[`${userId}|${lessonId}`, 1]]),
    );
    expect((await repo.countGrants({ courseIds: [otherCourse] })).size).toBe(0);
    await repo.removeAllForUser(userId);
    expect(await repo.listGrantsForUser(userId)).toHaveLength(0);
  });

  it("queues each alert once, hands each row to one worker and pages through subscribers", async () => {
    const extras = createMongoExtras();
    const [postingId, a, b] = [id(), id(), id()];
    await extras.alertDeliveries.enqueue(postingId, [a, b], now);
    await extras.alertDeliveries.enqueue(postingId, [a, b], now);
    expect(await extras.alertDeliveries.pendingCount()).toBe(2);
    const claims = await Promise.all([1, 2, 3].map(() => extras.alertDeliveries.claim(now)));
    const got = claims.filter((c) => c !== null);
    expect(got.map((c) => c.userId).sort()).toEqual([a, b].sort());

    const later = new Date(now.getTime() + 3_600_000);
    await extras.alertDeliveries.retry(got[0]!.id, later);
    expect(await extras.alertDeliveries.claim(now)).toBeNull();
    expect(await extras.alertDeliveries.claim(later)).toMatchObject({ tries: 1 });
    await extras.alertDeliveries.finish(got[1]!.id, "sent");
    expect(await extras.alertDeliveries.pendingCount()).toBe(0);

    for (const userId of [a, b])
      await extras.alerts.upsert({
        userId,
        departments: [],
        modes: [],
        keywords: "",
        active: true,
        createdAt: now,
        updatedAt: now,
      });
    const first = await extras.alerts.listActive(1);
    const second = await extras.alerts.listActive(1, first[0]!.userId);
    expect([first[0]!.userId, second[0]!.userId].sort()).toEqual([a, b].sort());
    expect(await extras.alerts.listActive(1, second[0]!.userId)).toHaveLength(0);
  });
});
