/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- lean documents */
import { Types, trusted } from "mongoose";
import { LessonFeedbackModel } from "./lessonFeedback.model.js";
import type { LessonFeedback, LessonFeedbackRepository } from "./lessonFeedback.types.js";

const toRow = (d: any): LessonFeedback => ({
  userId: String(d.userId),
  courseId: String(d.courseId),
  lessonId: String(d.lessonId),
  answer: d.answer,
  note: d.note ?? undefined,
  updatedAt: d.updatedAt,
});

const oid = (value: string) => new Types.ObjectId(value);

export function createMongoLessonFeedbackRepository(): LessonFeedbackRepository {
  return {
    async save(row) {
      const filter = { userId: oid(row.userId), lessonId: oid(row.lessonId) };
      const set = { courseId: oid(row.courseId), answer: row.answer, updatedAt: row.updatedAt };
      const update =
        row.note === undefined
          ? { $set: set, $unset: { note: 1 } }
          : { $set: { ...set, note: row.note } };
      try {
        await LessonFeedbackModel.updateOne(filter, update, { upsert: true });
      } catch (err) {
        // Two first answers at once: the unique index refuses one insert; it is now an update.
        if ((err as { code?: number }).code !== 11000) throw err;
        await LessonFeedbackModel.updateOne(filter, update);
      }
    },
    async find(userId, lessonId) {
      const d = await LessonFeedbackModel.findOne({
        userId: oid(userId),
        lessonId: oid(lessonId),
      }).lean();
      return d === null ? null : toRow(d);
    },
    async listForUser(userId) {
      const rows = await LessonFeedbackModel.find({ userId: oid(userId) })
        .sort({ updatedAt: -1 })
        .lean();
      return rows.map(toRow);
    },
    async tallies(courseId) {
      const count = (answer: string) => ({ $sum: { $cond: [{ $eq: ["$answer", answer] }, 1, 0] } });
      const rows = await LessonFeedbackModel.aggregate([
        ...(courseId === undefined ? [] : [{ $match: { courseId: oid(courseId) } }]),
        {
          $group: {
            _id: { courseId: "$courseId", lessonId: "$lessonId" },
            yes: count("yes"),
            no: count("no"),
            stuck: count("stuck"),
          },
        },
      ]);
      return rows.map((r: any) => ({
        courseId: String(r._id.courseId),
        lessonId: String(r._id.lessonId),
        yes: r.yes,
        no: r.no,
        stuck: r.stuck,
      }));
    },
    async recentNotes(courseId, limit) {
      const rows = await LessonFeedbackModel.find({
        courseId: oid(courseId),
        note: trusted({ $exists: true }),
      })
        .sort({ updatedAt: -1 })
        .limit(limit)
        .lean();
      return rows.map(toRow);
    },
  };
}
