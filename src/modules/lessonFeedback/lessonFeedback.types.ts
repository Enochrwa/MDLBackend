/**
 * "Was this lesson helpful?" (Sprint 23, R3). One answer per learner per lesson; answering again replaces it.
 * Staff see counts and notes without names (ADR 0027).
 */
export const LESSON_ANSWERS = ["yes", "no", "stuck"] as const;
export type LessonAnswer = (typeof LESSON_ANSWERS)[number];

export const NOTE_MAX = 300;

export interface LessonFeedback {
  userId: string;
  courseId: string;
  lessonId: string;
  answer: LessonAnswer;
  note?: string | undefined;
  updatedAt: Date;
}

export interface LessonTally {
  courseId: string;
  lessonId: string;
  yes: number;
  no: number;
  stuck: number;
}

export interface LessonFeedbackRepository {
  /** Creates or replaces the learner's answer for this lesson. */
  save(row: LessonFeedback): Promise<void>;
  find(userId: string, lessonId: string): Promise<LessonFeedback | null>;
  listForUser(userId: string): Promise<LessonFeedback[]>;
  /** Counts per lesson, for one course or for every course. */
  tallies(courseId?: string): Promise<LessonTally[]>;
  /** The newest answers of one course that carry a note. */
  recentNotes(courseId: string, limit: number): Promise<LessonFeedback[]>;
}
