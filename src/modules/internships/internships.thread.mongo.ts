/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- lean documents, as in internships.mongo.ts */
import { Schema, Types, model } from "mongoose";
import type { ThreadMessage, ThreadRepository } from "./internships.thread.js";

const messageSchema = new Schema(
  {
    applicationId: { type: Schema.Types.ObjectId, required: true },
    userId: { type: Schema.Types.ObjectId, required: true },
    senderId: { type: Schema.Types.ObjectId, required: true },
    fromStaff: { type: Boolean, required: true },
    text: { type: String, required: true, maxlength: 1100 },
    at: { type: Date, required: true },
  },
  { strict: "throw" },
);
messageSchema.index({ applicationId: 1, at: 1 });
messageSchema.index({ userId: 1 });

const cvSchema = new Schema(
  {
    applicationId: { type: Schema.Types.ObjectId, required: true, unique: true },
    userId: { type: Schema.Types.ObjectId, required: true },
    data: { type: Buffer, required: true },
    size: { type: Number, required: true },
    uploadedAt: { type: Date, required: true },
  },
  { strict: "throw" },
);
cvSchema.index({ userId: 1 });

export const ApplicationMessageModel = model("ApplicationMessage", messageSchema);
export const ApplicationCvModel = model("ApplicationCv", cvSchema);

const toMessage = (d: any): ThreadMessage => ({
  id: String(d._id),
  applicationId: String(d.applicationId),
  userId: String(d.userId),
  senderId: String(d.senderId),
  fromStaff: d.fromStaff,
  text: d.text,
  at: d.at,
});

const oid = (v: string) => new Types.ObjectId(v);

export function createMongoThreadRepository(): ThreadRepository {
  return {
    async list(applicationId) {
      const rows = await ApplicationMessageModel.find({ applicationId: oid(applicationId) })
        .sort({ at: 1, _id: 1 })
        .limit(500)
        .lean();
      return rows.map(toMessage);
    },
    async add(message) {
      const doc = await ApplicationMessageModel.create(message);
      return toMessage(doc.toObject());
    },
    async cvInfo(applicationId) {
      const d = await ApplicationCvModel.findOne({ applicationId: oid(applicationId) })
        .select({ size: 1, uploadedAt: 1 })
        .lean();
      return d === null ? null : { size: d.size, uploadedAt: d.uploadedAt };
    },
    async cvData(applicationId) {
      // Not lean: a lean document gives a BSON Binary rather than a Buffer.
      const d = await ApplicationCvModel.findOne({ applicationId: oid(applicationId) });
      return d === null ? null : d.data;
    },
    async putCv(applicationId, userId, data, at) {
      await ApplicationCvModel.updateOne(
        { applicationId: oid(applicationId) },
        { $set: { userId: oid(userId), data, size: data.length, uploadedAt: at } },
        { upsert: true },
      );
    },
    async removeCv(applicationId) {
      await ApplicationCvModel.deleteOne({ applicationId: oid(applicationId) });
    },
    async exportFor(userId) {
      const [messages, cvs] = await Promise.all([
        ApplicationMessageModel.find({ userId: oid(userId) })
          .sort({ at: 1 })
          .lean(),
        ApplicationCvModel.find({ userId: oid(userId) })
          .select({ size: 1, uploadedAt: 1 })
          .lean(),
      ]);
      return {
        messages: messages.map(toMessage),
        cvs: cvs.map((c) => ({ size: c.size, uploadedAt: c.uploadedAt })),
      };
    },
    async removeForUser(userId) {
      const [m, c] = await Promise.all([
        ApplicationMessageModel.deleteMany({ userId: oid(userId) }),
        ApplicationCvModel.deleteMany({ userId: oid(userId) }),
      ]);
      return m.deletedCount + c.deletedCount;
    },
  };
}
