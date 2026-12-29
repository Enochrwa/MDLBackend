import type { Page, PageRequest } from "../../core/page.js";

/** In-app notices (Sprint 18, U4; ADR 0023). Field meanings: docs/07-data-model.md. */
export const NOTICE_KINDS = [
  "assignment_accepted",
  "assignment_revision",
  "quiz_reopened",
  "application_shortlisted",
  "application_interview",
  "application_offered",
  "application_rejected",
  "application_placed",
  "application_message",
  "certificate_issued",
  "certificate_revoked",
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/** How long a notice lives. The database deletes it after this, read or not. */
export const NOTICE_TTL_SECONDS = 90 * 86_400;

export interface Notice {
  id: string;
  userId: string;
  kind: NoticeKind;
  /** Names the event, so the same event never makes two notices for one person. */
  dedupeKey: string;
  /** A public title (lesson, course or posting). Never feedback text or another person's name. */
  subject: string;
  /** A path on this site. */
  path: string;
  createdAt: Date;
  readAt?: Date | undefined;
}

export type NewNotice = Omit<Notice, "id" | "readAt">;

export interface NoticeRepository {
  /** False when this person already has a notice for this event. */
  add(input: NewNotice): Promise<boolean>;
  /** Newest first, only those created after `since`. */
  list(userId: string, since: Date, page: PageRequest): Promise<Page<Notice>>;
  countUnread(userId: string, since: Date): Promise<number>;
  /** False when there is no such notice for this person. Marking a read one again keeps the first time. */
  markRead(userId: string, id: string, at: Date): Promise<boolean>;
  markAllRead(userId: string, at: Date): Promise<void>;
  removeAllForUser(userId: string): Promise<number>;
}
