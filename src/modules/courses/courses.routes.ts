import type { RequestHandler } from "express";
import { Router } from "express";
import { AppError } from "../../core/errors.js";
import type { SessionCookieConfig } from "../../core/http/cookies.js";
import { authLocals, contextOf, optionalAuth, requireAuth } from "../auth/auth.middleware.js";
import type { AuthService } from "../auth/auth.service.js";
import { authorize } from "../auth/policy.js";
import type { User } from "../users/users.types.js";
import { getRequestId } from "../../core/errors.js";
import { catalogueQuerySchema, progressBodySchema, slugParam } from "./courses.schema.js";
import type { CoursesService } from "./courses.service.js";
import type { AssessmentsService } from "../assessments/assessments.service.js";
import { lessonFeedbackBody } from "../lessonFeedback/lessonFeedback.schema.js";
import type { LessonFeedbackRepository } from "../lessonFeedback/lessonFeedback.types.js";
import { submitAssignmentBody, submitQuizBody } from "../assessments/assessments.schema.js";

interface Deps {
  lessonFeedback: LessonFeedbackRepository;
  now: () => Date;
  auth: AuthService;
  courses: CoursesService;
  cookie: SessionCookieConfig;
  assessments: AssessmentsService;
  /** Applied to write routes (enrol, progress). */
  writeLimiter: RequestHandler;
  /** Tighter limit for quiz and assignment submits, which are graded work. */
  submitLimiter: RequestHandler;
}

/** The catalogue is identical for everyone, so browsers and a CDN may cache it briefly. */
const publicCache: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
  next();
};

export function createCoursesRouter({
  auth,
  courses,
  assessments,
  cookie,
  writeLimiter,
  submitLimiter,
  lessonFeedback,
  now,
}: Deps): Router {
  const router = Router();
  const required = requireAuth(auth, cookie);
  const optional = optionalAuth(auth)(cookie);

  const guard = (user: User, action: "learning:read" | "learning:write"): void => {
    if (!authorize(user, action, { ownerId: user.id })) {
      throw new AppError(403, "FORBIDDEN", "You are not allowed to do that.");
    }
  };

  // ----- Public (no personal data, cacheable) -------------------------------------------------
  router.get("/courses", publicCache, async (req, res) => {
    const q = catalogueQuerySchema.parse(req.query);
    res.json(
      await courses.catalogue({
        ...(q.category === undefined ? {} : { categorySlug: q.category }),
        ...(q.level === undefined ? {} : { level: q.level }),
        ...(q.language === undefined ? {} : { language: q.language }),
        ...(q.tag === undefined ? {} : { tag: q.tag }),
      }),
    );
  });

  router.get("/courses/:slug", publicCache, async (req, res) => {
    res.json({ course: await courses.courseDetail(slugParam.parse(req.params["slug"])) });
  });

  // ----- Personal (never cached; the global no-store header applies) --------------------------
  router.get("/learning", required, async (_req, res) => {
    const { user } = authLocals(res);
    guard(user, "learning:read");
    const [items, attention] = await Promise.all([
      courses.myLearning(user.id),
      courses.attention(user.id),
    ]);
    res.json({ items, attention });
  });

  router.get("/courses/:slug/enrolment", required, async (req, res) => {
    const { user } = authLocals(res);
    guard(user, "learning:read");
    res.json({
      enrolment: await courses.myEnrolment(user.id, slugParam.parse(req.params["slug"])),
    });
  });

  router.post("/courses/:slug/enrol", required, writeLimiter, async (req, res) => {
    const { user } = authLocals(res);
    guard(user, "learning:write");
    const ctx = contextOf(req, getRequestId(res));
    res
      .status(201)
      .json({ enrolment: await courses.enrol(user.id, slugParam.parse(req.params["slug"]), ctx) });
  });

  router.delete("/courses/:slug/enrol", required, writeLimiter, async (req, res) => {
    const { user } = authLocals(res);
    guard(user, "learning:write");
    await courses.withdraw(
      user.id,
      slugParam.parse(req.params["slug"]),
      contextOf(req, getRequestId(res)),
    );
    res.status(204).end();
  });

  /** Optional auth: free-preview lessons open to anyone; the service decides everything else. */
  router.get("/courses/:slug/lessons/:lessonSlug", optional, async (req, res) => {
    const user = res.locals["user"] as User | undefined;
    const lesson = await courses.lesson(
      user?.id,
      slugParam.parse(req.params["slug"]),
      slugParam.parse(req.params["lessonSlug"]),
    );
    res.json({ lesson });
  });

  router.put(
    "/courses/:slug/lessons/:lessonSlug/progress",
    required,
    writeLimiter,
    async (req, res) => {
      const { user } = authLocals(res);
      guard(user, "learning:write");
      const body = progressBodySchema.parse(req.body);
      const enrolment = await courses.saveProgress(
        user.id,
        slugParam.parse(req.params["slug"]),
        slugParam.parse(req.params["lessonSlug"]),
        body,
        contextOf(req, getRequestId(res)),
      );
      res.json({ enrolment });
    },
  );

  // ----- "Was this lesson helpful?" (Sprint 23). Only for people actually taking the course. -----------
  const takingLesson = async (userId: string, params: Record<string, unknown>) => {
    const { course, lesson, enrolment } = await courses.authorise(
      userId,
      slugParam.parse(params["slug"]),
      slugParam.parse(params["lessonSlug"]),
    );
    // A free preview is readable without enrolling, but an answer belongs to a learner of the course.
    if (
      enrolment === null ||
      enrolment.status === "withdrawn" ||
      enrolment.access.state !== "unlocked"
    )
      throw new AppError(403, "ENROLMENT_REQUIRED", "Enrol in this course first.");
    return { course, lesson };
  };
  const own = (row: { answer: string; note?: string | undefined } | null) =>
    row === null
      ? null
      : { answer: row.answer, ...(row.note === undefined ? {} : { note: row.note }) };

  router.get("/courses/:slug/lessons/:lessonSlug/feedback", required, async (req, res) => {
    const { user } = authLocals(res);
    guard(user, "learning:read");
    const { lesson } = await takingLesson(user.id, req.params);
    res.json({ feedback: own(await lessonFeedback.find(user.id, lesson.id)) });
  });

  router.put(
    "/courses/:slug/lessons/:lessonSlug/feedback",
    required,
    writeLimiter,
    async (req, res) => {
      const { user } = authLocals(res);
      guard(user, "learning:write");
      const { answer, note } = lessonFeedbackBody.parse(req.body);
      const { course, lesson } = await takingLesson(user.id, req.params);
      const row = {
        userId: user.id,
        courseId: course.id,
        lessonId: lesson.id,
        answer,
        // A note explains a problem; "yes" clears an older one.
        note: answer === "yes" || note === "" ? undefined : note,
        updatedAt: now(),
      };
      await lessonFeedback.save(row);
      res.json({ feedback: own(row) });
    },
  );

  // ----- Graded work (Sprint 8). The server grades; answers are never sent to the browser. -----------
  router.post(
    "/courses/:slug/lessons/:lessonSlug/quiz-attempts",
    required,
    submitLimiter,
    async (req, res) => {
      const { user } = authLocals(res);
      guard(user, "learning:write");
      const body = submitQuizBody.parse(req.body);
      const out = await assessments.submitQuiz(
        user.id,
        slugParam.parse(req.params["slug"]),
        slugParam.parse(req.params["lessonSlug"]),
        body,
        contextOf(req, getRequestId(res)),
      );
      // A replay is not a new attempt: 200 instead of 201, same body.
      res.status(out.replayed ? 200 : 201).json(out);
    },
  );

  router.put(
    "/courses/:slug/lessons/:lessonSlug/submission",
    required,
    submitLimiter,
    async (req, res) => {
      const { user } = authLocals(res);
      guard(user, "learning:write");
      const body = submitAssignmentBody.parse(req.body);
      res.json({
        submission: await assessments.submitAssignment(
          user.id,
          slugParam.parse(req.params["slug"]),
          slugParam.parse(req.params["lessonSlug"]),
          body,
        ),
      });
    },
  );

  return router;
}
