import { Router } from "express";
import { z } from "zod";
import { AppError, notFound } from "../../core/errors.js";
import { SUBMISSION_STATUSES } from "../assessments/assessments.types.js";
import { reviewBody } from "../assessments/assessments.schema.js";
import { authLocals } from "../auth/auth.middleware.js";
import { CURRENT_AGREEMENT_VERSION } from "../instructors/instructors.types.js";
import { actorOf } from "./admin.context.js";
import type { AdminDeps, StaffGuards } from "./admin.context.js";
import { createCourseAccess } from "./course.access.js";
import { objectIdLike, pageQuery } from "./admin.shared.js";
import { matchPeople, searchQuery } from "./search.js";

/** Staff side of Sprint 8: assignment review, instructor agreements and certificates. */
export function createLearningAdminRouter(deps: AdminDeps, guards: StaffGuards): Router {
  const router = Router();
  const access = createCourseAccess(deps);

  // ---- Assignment review (L2). Instructors see only submissions to their own courses. ----
  const queueQuery = z.strictObject({
    ...pageQuery,
    status: z.enum(SUBMISSION_STATUSES).optional(),
    q: searchQuery,
  });
  const scopeFor = async (userId: string, all: boolean): Promise<string[] | undefined> =>
    all ? undefined : deps.catalogueAdmin.courseIdsByOwner(userId);

  router.get("/assignments", ...guards.with("assignments:review"), async (req, res) => {
    const { q: search, ...q } = queueQuery.parse(req.query);
    const { user } = authLocals(res);
    const courseIds = await scopeFor(user.id, access.managesAll(user));
    res.json(
      await deps.assessments.reviewQueue({
        ...q,
        ...(courseIds === undefined ? {} : { courseIds }),
        ...(search === undefined ? {} : { userIds: await matchPeople(deps.users, search, user) }),
      }),
    );
  });

  router.post("/assignments/:id/review", ...guards.with("assignments:review"), async (req, res) => {
    const actor = actorOf(deps, req, res);
    const body = reviewBody.parse(req.body);
    const scope = await scopeFor(actor.user.id, access.managesAll(actor.user));
    await deps.assessments.review({
      reviewerId: actor.user.id,
      scope,
      submissionId: objectIdLike.parse(req.params["id"]),
      decision: body.decision,
      feedback: body.feedback,
      ctx: actor.ctx,
    });
    res.status(204).end();
  });

  // ---- Learners with no quiz attempts left (Sprint 17). Same scope as assignment review. ----
  router.get("/quiz-lockouts", ...guards.with("assignments:review"), async (req, res) => {
    const page = z.strictObject(pageQuery).parse(req.query);
    const { user } = authLocals(res);
    const scope = await scopeFor(user.id, access.managesAll(user));
    res.json(await deps.assessments.lockouts(scope, page));
  });

  router.post("/quiz-grants", ...guards.with("assignments:review"), async (req, res) => {
    const actor = actorOf(deps, req, res);
    const body = z
      .strictObject({
        userId: objectIdLike,
        // Seeded lesson ids are longer than an ObjectId in the in-memory store.
        lessonId: z.string().trim().min(1).max(80),
        reason: z.string().trim().min(3).max(300),
      })
      .parse(req.body);
    const scope = await scopeFor(actor.user.id, access.managesAll(actor.user));
    const { opensAt } = await deps.assessments.grantAttempt({
      ...body,
      staffId: actor.user.id,
      scope,
      ctx: actor.ctx,
    });
    res.status(201).json({ opensAt: opensAt.toISOString() });
  });

  // ---- "Was this lesson helpful?" (Sprint 23). Instructors reach only their own courses; no names. ----
  router.get("/courses/:id/lesson-feedback", ...guards.with("courses:read"), async (req, res) => {
    const { user } = authLocals(res);
    const course = await access.course(user, objectIdLike.parse(req.params["id"]));
    const [tallies, notes, lessons] = await Promise.all([
      deps.lessonFeedback.tallies(course.id),
      deps.lessonFeedback.recentNotes(course.id, 100),
      deps.catalogue.listPublishedLessons(course.id),
    ]);
    res.json({
      lessons: lessons.flatMap((l) => {
        const t = tallies.find((x) => x.lessonId === l.id);
        if (t === undefined) return [];
        return [
          {
            lessonId: l.id,
            title: l.title,
            yes: t.yes,
            no: t.no,
            stuck: t.stuck,
            notes: notes
              .filter((n) => n.lessonId === l.id)
              .map((n) => ({ answer: n.answer, note: n.note, at: n.updatedAt.toISOString() })),
          },
        ];
      }),
    });
  });

  // ---- Instructor agreements (L6) ----
  router.get(
    "/instructors/:userId/agreements",
    ...guards.with("instructors:manage"),
    async (req, res) => {
      const userId = objectIdLike.parse(req.params["userId"]);
      if ((await deps.users.findById(userId)) === null) throw notFound();
      const items = await deps.agreements.listForUser(userId);
      res.json({
        currentVersion: CURRENT_AGREEMENT_VERSION,
        items: items.map((a) => ({
          version: a.version,
          acceptedAt: a.acceptedAt.toISOString(),
          recordedBy: a.recordedBy,
          ...(a.note === undefined ? {} : { note: a.note }),
        })),
      });
    },
  );

  router.post(
    "/instructors/:userId/agreements",
    ...guards.with("instructors:manage"),
    async (req, res) => {
      const actor = actorOf(deps, req, res);
      const userId = objectIdLike.parse(req.params["userId"]);
      const body = z
        .strictObject({
          version: z
            .string()
            .regex(/^[A-Za-z0-9._-]{1,32}$/)
            .default(CURRENT_AGREEMENT_VERSION),
          acceptedAt: z.coerce.date().optional(),
          note: z.string().trim().min(1).max(200).optional(),
        })
        .parse(req.body);
      const target = await deps.users.findById(userId);
      if (target === null) throw notFound();
      const at = deps.now();
      if (body.acceptedAt !== undefined && body.acceptedAt.getTime() > at.getTime() + 86_400_000)
        throw new AppError(
          422,
          "VALIDATION_ERROR",
          "The acceptance date cannot be in the future.",
          [{ path: "acceptedAt", message: "Use the day the agreement was signed." }],
        );
      const saved = await deps.agreements.record({
        userId,
        version: body.version,
        acceptedAt: body.acceptedAt ?? at,
        recordedBy: actor.user.id,
        note: body.note,
        now: at,
      });
      await actor.record("admin.instructor.agreement", {
        targetType: "user",
        targetId: userId,
        detail: `version ${saved.version}`,
      });
      res.status(201).json({
        agreement: {
          version: saved.version,
          acceptedAt: saved.acceptedAt.toISOString(),
          recordedBy: saved.recordedBy,
        },
      });
    },
  );

  // ---- Certificates (L4) ----
  router.get("/certificates", ...guards.with("certificates:read"), async (req, res) => {
    const q = z
      .strictObject({
        ...pageQuery,
        status: z.enum(["valid", "revoked"]).optional(),
        q: searchQuery,
      })
      .parse(req.query);
    const userIds =
      q.q === undefined ? undefined : await matchPeople(deps.users, q.q, authLocals(res).user);
    res.json(await deps.certificates.list({ ...q, userIds }));
  });

  router.post(
    "/certificates/:id/revoke",
    ...guards.with("certificates:manage"),
    async (req, res) => {
      const actor = actorOf(deps, req, res);
      const { reason } = z
        .strictObject({ reason: z.string().trim().min(3).max(300) })
        .parse(req.body);
      await deps.certificates.revoke({
        id: objectIdLike.parse(req.params["id"]),
        reason,
        by: actor.user.id,
        ctx: actor.ctx,
      });
      res.status(204).end();
    },
  );

  return router;
}
