import type { ThreadMessage, ThreadRepository } from "../modules/internships/internships.thread.js";
import { paginate } from "../core/page.js";
import type {
  ExtrasRepositories,
  InternshipAlert,
  InternshipDraft,
  InternshipProfile,
  InternshipSave,
} from "../modules/internships/internships.extras.types.js";
import type {
  ApplicationRepository,
  PlacementRepository,
  PostingRepository,
} from "../modules/internships/internships.repository.js";
import type {
  Application,
  ApplicationStatus,
  Placement,
  Posting,
  PostingStatus,
} from "../modules/internships/internships.types.js";
import {
  APPLICATION_STATUSES,
  POSTING_STATUSES,
} from "../modules/internships/internships.types.js";

let counter = 0;
const nextId = (prefix: string): string => `${prefix}${String((counter += 1)).padStart(4, "0")}`;
const newest = <T extends { createdAt: Date }>(a: T, b: T): number =>
  b.createdAt.getTime() - a.createdAt.getTime();

import { averageScore } from "../modules/internships/internships.selection.js";
export function memoryPostings(): PostingRepository & { all: Posting[] } {
  const all: Posting[] = [];
  return {
    all,
    create(input) {
      const at = new Date();
      const posting: Posting = { ...input, id: nextId("post"), createdAt: at, updatedAt: at };
      all.push(posting);
      return Promise.resolve(posting);
    },
    findById: (id) => Promise.resolve(all.find((p) => p.id === id) ?? null),
    findBySlug: (slug) => Promise.resolve(all.find((p) => p.slug === slug) ?? null),
    slugExists: (slug) => Promise.resolve(all.some((p) => p.slug === slug)),
    update(id, patch, now) {
      const p = all.find((x) => x.id === id);
      if (p === undefined) return Promise.resolve(null);
      Object.assign(p, patch, { updatedAt: now });
      return Promise.resolve(p);
    },
    list(query) {
      const q = query.q?.toLowerCase();
      const rows = all
        .filter((p) => query.status === undefined || p.status === query.status)
        .filter((p) => query.department === undefined || p.department === query.department)
        .filter((p) => q === undefined || p.title.toLowerCase().includes(q))
        .sort(newest);
      return Promise.resolve(paginate(rows, query));
    },
    listPublished: () => Promise.resolve(all.filter((p) => p.status === "published").sort(newest)),
    countByStatus() {
      const out = Object.fromEntries(POSTING_STATUSES.map((s) => [s, 0])) as Record<
        PostingStatus,
        number
      >;
      for (const p of all) out[p.status] += 1;
      return Promise.resolve(out);
    },
  };
}

export function memoryApplications(): ApplicationRepository & { all: Application[] } {
  const all: Application[] = [];
  return {
    all,
    create(input) {
      if (all.some((a) => a.postingId === input.postingId && a.userId === input.userId)) {
        return Promise.reject(new Error("DUPLICATE"));
      }
      const at = new Date();
      const application: Application = {
        ...input,
        id: nextId("app"),
        notes: [],
        createdAt: at,
        updatedAt: at,
      };
      all.push(application);
      return Promise.resolve(application);
    },
    findById: (id) => Promise.resolve(all.find((a) => a.id === id) ?? null),
    findByPostingAndUser: (postingId, userId) =>
      Promise.resolve(all.find((a) => a.postingId === postingId && a.userId === userId) ?? null),
    listByUser: (userId) => Promise.resolve(all.filter((a) => a.userId === userId).sort(newest)),
    list(query) {
      const rows = all
        .filter((a) => query.postingId === undefined || a.postingId === query.postingId)
        .filter((a) => query.status === undefined || a.status === query.status)
        .filter((a) => query.userId === undefined || a.userId === query.userId)
        .filter((a) => query.userIds === undefined || query.userIds.includes(a.userId))
        .filter((a) => !query.awaiting || a.awaitingReply === true)
        .filter((a) => query.tag === undefined || (a.tags ?? []).includes(query.tag))
        .filter((a) =>
          query.reviewer === undefined
            ? true
            : query.reviewer === "none"
              ? (a.reviewerIds ?? []).length === 0
              : (a.reviewerIds ?? []).includes(query.reviewer),
        )
        .filter(
          (a) =>
            query.createdBefore === undefined ||
            a.createdAt.getTime() < query.createdBefore.getTime(),
        )
        .sort((a, b) => {
          if (query.sort === "oldest") return a.createdAt.getTime() - b.createdAt.getTime();
          if (query.sort === "score") {
            return (b.score ?? 0) - (a.score ?? 0) || a.createdAt.getTime() - b.createdAt.getTime();
          }
          if (query.sort === "match") {
            return (
              (b.matchPercent ?? -1) - (a.matchPercent ?? -1) ||
              a.createdAt.getTime() - b.createdAt.getTime()
            );
          }
          return newest(a, b);
        });
      return Promise.resolve(paginate(rows, query));
    },
    countsByPosting(ids) {
      const out: Record<string, number> = {};
      for (const id of ids) out[id] = all.filter((a) => a.postingId === id).length;
      return Promise.resolve(out);
    },
    countOpenByUser: (userId) =>
      Promise.resolve(
        all.filter(
          (a) =>
            a.userId === userId &&
            ["submitted", "shortlisted", "interview", "offered", "accepted"].includes(a.status),
        ).length,
      ),
    countWaiting: (before) =>
      Promise.resolve(
        all.filter((a) => a.status === "submitted" && a.createdAt.getTime() < before.getTime())
          .length,
      ),
    setSelection(id, patch, now) {
      const a = all.find((x) => x.id === id);
      if (a === undefined) return Promise.resolve(null);
      Object.assign(a, patch, { updatedAt: now });
      return Promise.resolve(a);
    },
    setScorecard(id, card, now) {
      const a = all.find((x) => x.id === id);
      if (a === undefined) return Promise.resolve(null);
      a.scorecards = [...(a.scorecards ?? []).filter((c) => c.by !== card.by), card];
      a.score = averageScore(a.scorecards);
      a.updatedAt = now;
      return Promise.resolve(a);
    },
    setInterview(id, interview, now) {
      const a = all.find((x) => x.id === id);
      if (a === undefined) return Promise.resolve(null);
      a.interview = interview;
      a.updatedAt = now;
      return Promise.resolve(a);
    },
    transition(id, from, event, patch) {
      const a = all.find((x) => x.id === id);
      if (a === undefined || a.status !== from) return Promise.resolve(null);
      a.status = event.to;
      a.events.push(event);
      a.updatedAt = event.at;
      if (patch?.messageToApplicant !== undefined) a.messageToApplicant = patch.messageToApplicant;
      if (patch?.agreementAcceptedAt !== undefined)
        a.agreementAcceptedAt = patch.agreementAcceptedAt;
      if (patch?.agreementVersion !== undefined) a.agreementVersion = patch.agreementVersion;
      return Promise.resolve(a);
    },
    patch(id, patch, now) {
      const a = all.find((x) => x.id === id);
      if (a === undefined) return Promise.resolve(null);
      if (patch.awaitingReply !== undefined) a.awaitingReply = patch.awaitingReply;
      if (patch.guardianVerified !== undefined && a.guardian !== undefined) {
        a.guardian = {
          ...a.guardian,
          verifiedAt: patch.guardianVerified.at,
          verifiedBy: patch.guardianVerified.by,
        };
      }
      if (patch.messageToApplicant !== undefined) a.messageToApplicant = patch.messageToApplicant;
      a.updatedAt = now;
      return Promise.resolve(a);
    },
    addNote(id, note, now) {
      const a = all.find((x) => x.id === id);
      if (a === undefined) return Promise.resolve(null);
      a.notes.push(note);
      a.updatedAt = now;
      return Promise.resolve(a);
    },
    countByStatus(postingId) {
      const out = Object.fromEntries(APPLICATION_STATUSES.map((s) => [s, 0])) as Record<
        ApplicationStatus,
        number
      >;
      for (const a of all)
        if (postingId === undefined || a.postingId === postingId) out[a.status] += 1;
      return Promise.resolve(out);
    },
  };
}

export function memoryPlacements(): PlacementRepository & { all: Placement[] } {
  const all: Placement[] = [];
  const active = (p: Placement): boolean => p.status === "active";
  return {
    all,
    create(input) {
      if (all.some((p) => p.applicationId === input.applicationId)) {
        return Promise.reject(new Error("DUPLICATE"));
      }
      const at = new Date();
      const placement: Placement = {
        ...input,
        id: nextId("plc"),
        feedback: [],
        createdAt: at,
        updatedAt: at,
      };
      all.push(placement);
      return Promise.resolve(placement);
    },
    findById: (id) => Promise.resolve(all.find((p) => p.id === id) ?? null),
    findByApplication: (applicationId) =>
      Promise.resolve(all.find((p) => p.applicationId === applicationId) ?? null),
    listByUser: (userId) => Promise.resolve(all.filter((p) => p.userId === userId).sort(newest)),
    listBySupervisor: (id) =>
      Promise.resolve(all.filter((p) => p.supervisorId === id).sort(newest)),
    list(query) {
      const rows = all
        .filter((p) => query.status === undefined || p.status === query.status)
        .filter((p) => query.postingId === undefined || p.postingId === query.postingId)
        .filter((p) => query.supervisorId === undefined || p.supervisorId === query.supervisorId)
        .sort(newest);
      return Promise.resolve(paginate(rows, query));
    },
    countActiveBySupervisor: (id) =>
      Promise.resolve(all.filter((p) => p.supervisorId === id && active(p)).length),
    countActiveByPosting: (id) =>
      Promise.resolve(all.filter((p) => p.postingId === id && active(p)).length),
    activeCountsByPosting(ids) {
      const out: Record<string, number> = {};
      for (const id of ids) out[id] = all.filter((p) => p.postingId === id && active(p)).length;
      return Promise.resolve(out);
    },
    activeLoadBySupervisor() {
      const out: Record<string, number> = {};
      for (const p of all) if (active(p)) out[p.supervisorId] = (out[p.supervisorId] ?? 0) + 1;
      return Promise.resolve(out);
    },
    setSupervisor(id, supervisorId, now) {
      const p = all.find((x) => x.id === id);
      if (p === undefined) return Promise.resolve(null);
      p.supervisorId = supervisorId;
      p.updatedAt = now;
      return Promise.resolve(p);
    },
    end(id, status, summary, at) {
      const p = all.find((x) => x.id === id);
      if (p === undefined || !active(p)) return Promise.resolve(null);
      p.status = status;
      p.outcomeSummary = summary;
      p.endedAt = at;
      p.updatedAt = at;
      return Promise.resolve(p);
    },
    setCompletion(id, completion, now) {
      const p = all.find((x) => x.id === id);
      if (p?.status !== "completed") return Promise.resolve(null);
      p.completion = completion;
      p.updatedAt = now;
      return Promise.resolve(p);
    },
    addFeedback(id, feedback, now) {
      const p = all.find((x) => x.id === id);
      if (p === undefined) return Promise.resolve(null);
      p.feedback.push(feedback);
      p.updatedAt = now;
      return Promise.resolve(p);
    },
  };
}

export function memoryExtras(): ExtrasRepositories & {
  profileRows: InternshipProfile[];
  draftRows: InternshipDraft[];
  saveRows: InternshipSave[];
  alertRows: InternshipAlert[];
} {
  const profileRows: InternshipProfile[] = [];
  const draftRows: InternshipDraft[] = [];
  const saveRows: InternshipSave[] = [];
  const alertRows: InternshipAlert[] = [];
  const drop = <T>(rows: T[], keep: (r: T) => boolean): number => {
    let n = 0;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i];
      if (row !== undefined && !keep(row)) {
        rows.splice(i, 1);
        n += 1;
      }
    }
    return n;
  };
  const deliveries: {
    id: string;
    postingId: string;
    userId: string;
    tries: number;
    status: string;
    notBefore: Date;
  }[] = [];
  let sequence = 0;
  return {
    profileRows,
    draftRows,
    saveRows,
    alertRows,
    profiles: {
      get: (userId) => Promise.resolve(profileRows.find((p) => p.userId === userId) ?? null),
      upsert(profile) {
        drop(profileRows, (p) => p.userId !== profile.userId);
        profileRows.push({ ...profile });
        return Promise.resolve(profile);
      },
      remove: (userId) => Promise.resolve(drop(profileRows, (p) => p.userId !== userId) > 0),
    },
    drafts: {
      get: (userId, postingId) =>
        Promise.resolve(
          draftRows.find((d) => d.userId === userId && d.postingId === postingId) ?? null,
        ),
      upsert(draft) {
        const prev = draftRows.find(
          (d) => d.userId === draft.userId && d.postingId === draft.postingId,
        );
        drop(draftRows, (d) => !(d.userId === draft.userId && d.postingId === draft.postingId));
        const row: InternshipDraft = { ...draft, remindedAt: prev?.remindedAt };
        draftRows.push(row);
        return Promise.resolve(row);
      },
      remove: (userId, postingId) =>
        Promise.resolve(
          drop(draftRows, (d) => !(d.userId === userId && d.postingId === postingId)) > 0,
        ),
      listByUser: (userId) => Promise.resolve(draftRows.filter((d) => d.userId === userId)),
      listForReminder: (ids) =>
        Promise.resolve(
          draftRows.filter((d) => ids.includes(d.postingId) && d.remindedAt === undefined),
        ),
      markReminded(userId, postingId, at) {
        const d = draftRows.find((x) => x.userId === userId && x.postingId === postingId);
        if (d !== undefined) d.remindedAt = at;
        return Promise.resolve();
      },
    },
    saves: {
      add(userId, postingId, now) {
        if (saveRows.some((s) => s.userId === userId && s.postingId === postingId))
          return Promise.resolve(false);
        saveRows.push({ userId, postingId, createdAt: now });
        return Promise.resolve(true);
      },
      remove: (userId, postingId) =>
        Promise.resolve(
          drop(saveRows, (s) => !(s.userId === userId && s.postingId === postingId)) > 0,
        ),
      listByUser: (userId) =>
        Promise.resolve(
          saveRows
            .filter((s) => s.userId === userId)
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
        ),
      has: (userId, postingId) =>
        Promise.resolve(saveRows.some((s) => s.userId === userId && s.postingId === postingId)),
      listForReminder: (ids) =>
        Promise.resolve(
          saveRows.filter((s) => ids.includes(s.postingId) && s.remindedAt === undefined),
        ),
      markReminded(userId, postingId, at) {
        const s = saveRows.find((x) => x.userId === userId && x.postingId === postingId);
        if (s !== undefined) s.remindedAt = at;
        return Promise.resolve();
      },
    },
    alerts: {
      get: (userId) => Promise.resolve(alertRows.find((a) => a.userId === userId) ?? null),
      upsert(alert) {
        drop(alertRows, (a) => a.userId !== alert.userId);
        alertRows.push({ ...alert });
        return Promise.resolve(alert);
      },
      remove: (userId) => Promise.resolve(drop(alertRows, (a) => a.userId !== userId) > 0),
      listActive: (limit, afterUserId) =>
        Promise.resolve(
          alertRows
            .filter((a) => a.active && (afterUserId === undefined || a.userId > afterUserId))
            .sort((a, b) => (a.userId < b.userId ? -1 : 1))
            .slice(0, limit),
        ),
    },
    alertDeliveries: {
      enqueue(postingId, userIds, now) {
        for (const userId of userIds)
          if (!deliveries.some((d) => d.postingId === postingId && d.userId === userId))
            deliveries.push({
              id: `d${String((sequence += 1))}`,
              postingId,
              userId,
              tries: 0,
              status: "pending",
              notBefore: now,
            });
        return Promise.resolve();
      },
      claim(now) {
        const row = deliveries.find((d) => d.status === "pending" && d.notBefore <= now);
        if (row === undefined) return Promise.resolve(null);
        row.status = "sending";
        const { id, postingId, userId, tries } = row;
        return Promise.resolve({ id, postingId, userId, tries });
      },
      finish(id, outcome) {
        const row = deliveries.find((d) => d.id === id);
        if (row !== undefined) row.status = outcome;
        return Promise.resolve();
      },
      retry(id, notBefore) {
        const row = deliveries.find((d) => d.id === id);
        if (row !== undefined) {
          row.tries += 1;
          row.status = notBefore === null ? "failed" : "pending";
          if (notBefore !== null) row.notBefore = notBefore;
        }
        return Promise.resolve();
      },
      pendingCount: () => Promise.resolve(deliveries.filter((d) => d.status === "pending").length),
    },
    removeAllForUser(userId) {
      return Promise.resolve({
        profile: drop(profileRows, (p) => p.userId !== userId),
        drafts: drop(draftRows, (d) => d.userId !== userId),
        saves: drop(saveRows, (s) => s.userId !== userId),
        alerts: drop(alertRows, (a) => a.userId !== userId),
        alertDeliveries: drop(deliveries, (d) => d.userId !== userId),
      });
    },
  };
}

/** The three internship repositories, in memory, for tests and the dev server. */
export function memoryInternshipDeps() {
  return {
    internshipExtras: memoryExtras(),
    internshipPostings: memoryPostings(),
    internshipApplications: memoryApplications(),
    internshipPlacements: memoryPlacements(),
    internshipThread: memoryThread(),
  };
}

export function memoryThread(): ThreadRepository {
  let messages: ThreadMessage[] = [];
  const cvs = new Map<string, { userId: string; data: Buffer; uploadedAt: Date }>();
  const info = (c: { data: Buffer; uploadedAt: Date }) => ({
    size: c.data.length,
    uploadedAt: c.uploadedAt,
  });
  return {
    list: (id) => Promise.resolve(messages.filter((m) => m.applicationId === id)),
    add(message) {
      const row = { ...message, id: `msg${String(messages.length + 1)}` };
      messages.push(row);
      return Promise.resolve(row);
    },
    cvInfo: (id) => {
      const c = cvs.get(id);
      return Promise.resolve(c === undefined ? null : info(c));
    },
    cvData: (id) => Promise.resolve(cvs.get(id)?.data ?? null),
    putCv(id, userId, data, uploadedAt) {
      cvs.set(id, { userId, data, uploadedAt });
      return Promise.resolve();
    },
    removeCv(id) {
      cvs.delete(id);
      return Promise.resolve();
    },
    exportFor: (userId) =>
      Promise.resolve({
        messages: messages.filter((m) => m.userId === userId),
        cvs: [...cvs.values()].filter((c) => c.userId === userId).map(info),
      }),
    removeForUser(userId) {
      const before = messages.length + cvs.size;
      messages = messages.filter((m) => m.userId !== userId);
      for (const [id, c] of cvs) if (c.userId === userId) cvs.delete(id);
      return Promise.resolve(before - messages.length - cvs.size);
    },
  };
}
