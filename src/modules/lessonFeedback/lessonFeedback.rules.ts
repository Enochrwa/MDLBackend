import type { LessonTally } from "./lessonFeedback.types.js";

/** Lessons people struggle with: most "no" and "stuck" answers first, then the larger share of them. */
export function weakestLessons(tallies: LessonTally[], limit = 5): LessonTally[] {
  const bad = (t: LessonTally) => t.no + t.stuck;
  const share = (t: LessonTally) => bad(t) / (bad(t) + t.yes);
  return tallies
    .filter((t) => bad(t) > 0)
    .sort((a, b) => bad(b) - bad(a) || share(b) - share(a) || a.lessonId.localeCompare(b.lessonId))
    .slice(0, limit);
}
