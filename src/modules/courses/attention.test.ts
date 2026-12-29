import { describe, expect, it } from "vitest";
import { createCoursesService } from "./courses.service.js";

/** The "needs your attention" rule (Sprint 18, U1) at service level. */
function setup(
  over: { status?: string; grants?: number; passed?: boolean; courseStatus?: string } = {},
) {
  const attempt = (n: number) => ({
    courseId: "c1",
    lessonId: "l-quiz",
    attemptNumber: n,
    passed: over.passed === true && n === 2,
  });
  const deps = {
    enrolments: {
      listForUser: () =>
        Promise.resolve([
          { courseId: "c1", status: over.status ?? "active", access: { state: "unlocked" } },
        ]),
    },
    catalogue: {
      findCoursesByIds: () =>
        Promise.resolve([
          { id: "c1", slug: "web", title: "Web", status: over.courseStatus ?? "published" },
        ]),
      listPublishedLessons: () =>
        Promise.resolve([
          { id: "l-quiz", slug: "quiz", title: "Quiz", quiz: { maxAttempts: 2 } },
          { id: "l-work", slug: "work", title: "Work" },
        ]),
    },
    attempts: {
      listForUser: () => Promise.resolve([attempt(1), attempt(2)]),
      listGrantsForUser: () =>
        Promise.resolve(Array.from({ length: over.grants ?? 0 }, () => ({ lessonId: "l-quiz" }))),
    },
    submissions: {
      listForUser: () =>
        Promise.resolve([{ courseId: "c1", lessonId: "l-work", status: "needs_revision" }]),
    },
  } as unknown as Parameters<typeof createCoursesService>[0];
  return createCoursesService(deps);
}

describe("what needs the learner's attention", () => {
  it("lists a locked quiz and work sent back", async () => {
    const items = await setup().attention("u");
    expect(items.map((i) => [i.type, i.lesson.slug])).toEqual([
      ["locked_quiz", "quiz"],
      ["revision", "work"],
    ]);
  });

  it("drops the quiz once a try is granted or passed", async () => {
    expect((await setup({ grants: 1 }).attention("u")).map((i) => i.type)).toEqual(["revision"]);
    expect((await setup({ passed: true }).attention("u")).map((i) => i.type)).toEqual(["revision"]);
  });

  it("says nothing about a course taken back to draft", async () => {
    expect(await setup({ courseStatus: "draft" }).attention("u")).toEqual([]);
  });

  it("says nothing about a finished or withdrawn course", async () => {
    expect(await setup({ status: "completed" }).attention("u")).toEqual([]);
    expect(await setup({ status: "withdrawn" }).attention("u")).toEqual([]);
  });
});

describe("the learner's data export", () => {
  it("includes where they stopped in a video", async () => {
    const service = createCoursesService({
      enrolments: { listForUser: () => Promise.resolve([]) },
      progress: {
        listForUser: () =>
          Promise.resolve([
            {
              courseId: "c1",
              lessonId: "l1",
              status: "in_progress",
              positionSec: 95,
              firstStartedAt: new Date(0),
            },
          ]),
      },
      catalogue: {
        findCoursesByIds: () => Promise.resolve([{ id: "c1", slug: "web" }]),
        listPublishedLessons: () => Promise.resolve([{ id: "l1", slug: "intro" }]),
      },
    } as unknown as Parameters<typeof createCoursesService>[0]);
    expect((await service.exportLearning("u")).lessonProgress).toMatchObject([
      { lesson: "intro", positionSec: 95 },
    ]);
  });
});
