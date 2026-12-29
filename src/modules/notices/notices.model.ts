import { Schema, model } from "mongoose";
import { NOTICE_KINDS, NOTICE_TTL_SECONDS } from "./notices.types.js";

export const noticeSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    kind: { type: String, enum: NOTICE_KINDS, required: true },
    dedupeKey: { type: String, required: true, maxlength: 200 },
    subject: { type: String, required: true, maxlength: 200 },
    path: { type: String, required: true, maxlength: 300, match: /^\/(?!\/)/ },
    createdAt: { type: Date, required: true },
    readAt: { type: Date },
  },
  { timestamps: false, versionKey: false, strict: "throw" },
);
noticeSchema.index({ userId: 1, dedupeKey: 1 }, { unique: true });
noticeSchema.index({ userId: 1, createdAt: -1 });
noticeSchema.index({ userId: 1, readAt: 1 });
noticeSchema.index({ createdAt: 1 }, { expireAfterSeconds: NOTICE_TTL_SECONDS });

export const NoticeModel = model("Notice", noticeSchema);
