import { describe, expect, it } from "vitest";
import { memoryQuizAttempts, memorySubmissions } from "../../testing/memory.assessments.js";
import { createAssessmentsService } from "./assessments.service.js";
import type { AssessmentsDeps } from "./assessments.service.js";

/**
 * The locked list at service level (Sprint 18, task A): no password hashing or HTTP, so it covers the rule that
 * matters, which is that nothing is cut off before it is known who is locked.
 */
function setup() {
  const attempts = memoryQuizAttempts();
  const deps = {
    attempts,
    submissions: memorySubmissions(),
    catalogueAdmin: {
      findLessonById: (id: string) =>
        Promise.resolve({ id, title: `Lesson ${id}`, quiz: { maxAttempts: 2 } }),
    },
    catalogue: {
      findCoursesByIds: (ids: string[]) =>
        Promise.resolve(ids.map((id) => ({ id, title: `Course ${id}` }))),
    },
    users: { findById: (id: string) => Promise.resolve({ id, displayName: `Name ${id}` }) },
  } as unknown as AssessmentsDeps;
  const service = createAssessmentsService(deps);

  const fail = async (userId: string, courseId: string, times: number, day: number) => {
    for (let n = 1; n <= times; n += 1)
      await attempts.create({
        userId,
        courseId,
        lessonId: "quiz",
        attemptNumber: n,
        idempotencyKey: `${userId}-key-${String(n)}`,
        answers: {},
        scorePercent: 10 * n,
        passed: false,
        incorrectQuestionIds: [],
        submittedAt: new Date(Date.UTC(2026, 0, day, 0, n)),
      });
  };
  return { attempts, service, fail };
}

const first = { page: 1, pageSize: 25 };

describe("locked learners (Sprint 18, task A)", () => {
  it("finds a learner locked long before 500 newer unpassed quizzes", async () => {
    const { service, fail } = setup();
    await fail("old", "c1", 2, 1);
    // Newer learners who still have a try left: they used to fill the whole 500-row window.
    for (let i = 0; i < 600; i += 1) await fail(`new${String(i)}`, "c1", 1, 2);
    const page = await service.lockouts(undefined, first);
    expect(page.total).toBe(1);
    expect(page.items.map((i) => i.userId)).toEqual(["old"]);
  });

  it("reaches every locked learner exactly once across pages, newest first", async () => {
    const { service, fail } = setup();
    for (let i = 0; i < 620; i += 1) await fail(`u${String(i)}`, "c1", 2, 1 + (i % 28));
    const seen: string[] = [];
    const dates: string[] = [];
    for (let page = 1; page <= 7; page += 1) {
      const res = await service.lockouts(undefined, { page, pageSize: 100 });
      expect(res.total).toBe(620);
      seen.push(...res.items.map((i) => i.userId));
      dates.push(...res.items.map((i) => i.lastAttemptAt));
    }
    expect(new Set(seen).size).toBe(620);
    expect(seen).toHaveLength(620);
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it("keeps an instructor to their own courses, and shows nothing with none", async () => {
    const { service, fail } = setup();
    await fail("mine", "c1", 2, 1);
    await fail("theirs", "c2", 2, 2);
    expect((await service.lockouts(["c1"], first)).items.map((i) => i.userId)).toEqual(["mine"]);
    expect((await service.lockouts([], first)).total).toBe(0);
    expect((await service.lockouts(undefined, first)).total).toBe(2);
  });

  it("leaves out a learner who has a granted try left or has passed", async () => {
    const { attempts, service, fail } = setup();
    await fail("granted", "c1", 2, 1);
    await attempts.addGrant({
      userId: "granted",
      courseId: "c1",
      lessonId: "quiz",
      grantNumber: 1,
      reason: "Studied",
      grantedBy: "staff",
      grantedAt: new Date(),
      opensAt: new Date(),
    });
    expect((await service.lockouts(undefined, first)).total).toBe(0);
  });
});
