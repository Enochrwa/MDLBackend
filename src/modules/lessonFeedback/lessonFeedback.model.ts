import { Schema, model } from "mongoose";
import { LESSON_ANSWERS, NOTE_MAX } from "./lessonFeedback.types.js";

const schema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    courseId: { type: Schema.Types.ObjectId, required: true },
    lessonId: { type: Schema.Types.ObjectId, required: true },
    answer: { type: String, enum: [...LESSON_ANSWERS], required: true },
    note: { type: String, maxlength: NOTE_MAX },
    updatedAt: { type: Date, required: true },
  },
  { strict: "throw", versionKey: false },
);
schema.index({ userId: 1, lessonId: 1 }, { unique: true });
schema.index({ courseId: 1, updatedAt: -1 });

export const LessonFeedbackModel = model("LessonFeedback", schema);
