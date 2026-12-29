/* eslint-disable @typescript-eslint/require-await -- in-memory fake of an async interface */
import type {
  LessonFeedback,
  LessonFeedbackRepository,
  LessonTally,
} from "../modules/lessonFeedback/lessonFeedback.types.js";

export function memoryLessonFeedback(): LessonFeedbackRepository & {
  all: Map<string, LessonFeedback>;
} {
  const all = new Map<string, LessonFeedback>();
  const newest = (a: LessonFeedback, b: LessonFeedback) =>
    b.updatedAt.getTime() - a.updatedAt.getTime();
  return {
    all,
    async save(row) {
      all.set(`${row.userId}:${row.lessonId}`, { ...row });
    },
    async find(userId, lessonId) {
      return all.get(`${userId}:${lessonId}`) ?? null;
    },
    async listForUser(userId) {
      return [...all.values()].filter((r) => r.userId === userId).sort(newest);
    },
    async tallies(courseId) {
      const out = new Map<string, LessonTally>();
      for (const r of all.values()) {
        if (courseId !== undefined && r.courseId !== courseId) continue;
        const t = out.get(r.lessonId) ?? {
          courseId: r.courseId,
          lessonId: r.lessonId,
          yes: 0,
          no: 0,
          stuck: 0,
        };
        t[r.answer] += 1;
        out.set(r.lessonId, t);
      }
      return [...out.values()];
    },
    async recentNotes(courseId, limit) {
      return [...all.values()]
        .filter((r) => r.courseId === courseId && r.note !== undefined)
        .sort(newest)
        .slice(0, limit);
    },
  };
}
