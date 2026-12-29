import { z } from "zod";
import { LESSON_ANSWERS, NOTE_MAX } from "./lessonFeedback.types.js";

export const lessonFeedbackBody = z.strictObject({
  answer: z.enum(LESSON_ANSWERS),
  note: z.string().trim().max(NOTE_MAX).optional(),
});
