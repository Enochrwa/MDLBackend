import { AppError, notFound } from "../../core/errors.js";
import { paginate } from "../../core/page.js";
import type { Page, PageRequest } from "../../core/page.js";
import { ipPrefix } from "../../core/security/tokens.js";
import type { AuditLog } from "../audit/audit.js";
import type { RequestContext } from "../auth/auth.service.js";
import type { CatalogueAdminRepository } from "../courses/courses.admin.js";
import type { CatalogueRepository } from "../courses/courses.repository.js";
import type { CoursesService } from "../courses/courses.service.js";
import type { DeliveryMail, Mailer } from "../auth/mailer.js";
import type { NoticeSink } from "../notices/notices.service.js";
import { wantsEmail } from "../users/notify.js";
import type { UserRepository } from "../users/users.repository.js";
import { toAttemptResult, toQuizState, toSubmissionDto } from "./assessments.dto.js";
import type { AttemptResultDto, QuizStateDto, SubmissionDto } from "./assessments.dto.js";
import { grantKey } from "./assessments.repository.js";
import type { QuizAttemptRepository, SubmissionRepository } from "./assessments.repository.js";
import { GRANT_WAIT_MS, MAX_QUIZ_GRANTS, answerProblems, gradeQuiz } from "./assessments.rules.js";
import { AttemptConflictError } from "./assessments.types.js";
import type { AssignmentSubmission } from "./assessments.types.js";

export interface AssessmentsDeps {
  courses: CoursesService;
  catalogue: CatalogueRepository;
  catalogueAdmin: CatalogueAdminRepository;
  attempts: QuizAttemptRepository;
  submissions: SubmissionRepository;
  users: Pick<UserRepository, "findById">;
  audit: AuditLog;
  mailer: Pick<Mailer, "sendDelivery">;
  notices?: NoticeSink;
  now?: () => Date;
}

/** What staff see in the review queue. The learner's display name only: no email, no id of the account. */
export interface ReviewItemDto {
  id: string;
  status: AssignmentSubmission["status"];
  learnerName: string;
  course: { id: string; slug: string; title: string };
  lesson: { id: string; title: string; instructions: string };
  text?: string;
  link?: string;
  feedback?: string;
  revision: number;
  submittedAt: string;
  reviewedAt?: string;
}

export interface QuizSubmitResult {
  result: AttemptResultDto;
  quizState: QuizStateDto;
  /** True when this request repeated an earlier submit: nothing was counted twice. */
  replayed: boolean;
}

const MAX_CONFLICT_RETRIES = 3;

export interface LockoutDto {
  userId: string;
  learnerName: string;
  course: { id: string; title: string };
  lesson: { id: string; title: string };
  attemptsUsed: number;
  bestScorePercent: number;
  lastAttemptAt: string;
}

export function createAssessmentsService(deps: AssessmentsDeps) {
  const { courses, catalogue, catalogueAdmin, attempts, submissions, audit } = deps;
  const now = deps.now ?? ((): Date => new Date());

  const unlockedOrThrow = (
    enrolment: Awaited<ReturnType<CoursesService["authorise"]>>["enrolment"],
  ) => {
    if (
      enrolment === null ||
      enrolment.status === "withdrawn" ||
      enrolment.access.state !== "unlocked"
    )
      throw new AppError(403, "ENROLMENT_REQUIRED", "Enrol in this course to open its lessons.");
  };

  /**
   * Tells a learner about their coursework: an in-app notice and an email, each only if they want that kind.
   * Never fails the action.
   */
  async function tell(
    userId: string,
    courseId: string,
    lessonId: string,
    kind: Extract<DeliveryMail, "assignment_accepted" | "assignment_revision" | "quiz_reopened">,
    occurrence: string,
  ): Promise<void> {
    try {
      const [user, lesson, found] = await Promise.all([
        deps.users.findById(userId),
        catalogueAdmin.findLessonById(lessonId),
        catalogue.findCoursesByIds([courseId]),
      ]);
      const course = found[0];
      if (lesson === null || course === undefined) return;
      const path = `/courses/${course.slug}/learn/${lesson.slug}`;
      await deps.notices?.send(userId, { kind, occurrence, subject: lesson.title, path });
      if (!wantsEmail(user)) return;
      await deps.mailer.sendDelivery(user.email, user.displayName, kind, {
        subject: course.title,
        path,
      });
    } catch {
      /* the decision is already saved; a mail problem must not undo or fail it */
    }
  }

  return {
    /**
     * Learners with no quiz attempt left, one page at a time, most recent first. `courseIds` limits it to an
     * instructor's own courses. Every unpassed quiz is looked at before paging, so none is out of reach; lessons
     * and courses are read once each, and learner names only for the page shown.
     */
    async lockouts(courseIds: string[] | undefined, page: PageRequest): Promise<Page<LockoutDto>> {
      const [failed, grants] = await Promise.all([
        attempts.listFailed({ courseIds }),
        attempts.countGrants({ courseIds }),
      ]);
      const lessonIds = [...new Set(failed.map((r) => r.lessonId))];
      const lessons = new Map(
        await Promise.all(
          lessonIds.map(async (id) => [id, await catalogueAdmin.findLessonById(id)] as const),
        ),
      );
      const courseList = await catalogue.findCoursesByIds([
        ...new Set(failed.map((r) => r.courseId)),
      ]);
      const courseById = new Map(courseList.map((c) => [c.id, c]));
      const locked = failed.flatMap((row) => {
        const lesson = lessons.get(row.lessonId);
        const course = courseById.get(row.courseId);
        if (lesson?.quiz === undefined || course === undefined) return [];
        const granted = grants.get(grantKey(row.userId, row.lessonId)) ?? 0;
        return row.used < lesson.quiz.maxAttempts + granted ? [] : [{ row, lesson, course }];
      });
      const slice = paginate(locked, page);
      const items = await Promise.all(
        slice.items.map(async ({ row, lesson, course }): Promise<LockoutDto> => {
          const learner = await deps.users.findById(row.userId);
          return {
            userId: row.userId,
            learnerName: learner?.displayName ?? "(removed account)",
            course: { id: course.id, title: course.title },
            lesson: { id: lesson.id, title: lesson.title },
            attemptsUsed: row.used,
            bestScorePercent: row.bestScorePercent,
            lastAttemptAt: row.lastAt.toISOString(),
          };
        }),
      );
      return { ...slice, items };
    },

    /** Gives one more try to a learner who has none left. `scope` limits instructors to their own courses. */
    async grantAttempt(input: {
      staffId: string;
      scope: string[] | undefined;
      userId: string;
      lessonId: string;
      reason: string;
      ctx: RequestContext;
    }): Promise<{ opensAt: Date }> {
      const history = await attempts.listForLesson(input.userId, input.lessonId);
      const courseId = history[0]?.courseId;
      if (courseId === undefined || (input.scope !== undefined && !input.scope.includes(courseId)))
        throw notFound();
      // Nobody grants themselves another try.
      if (input.userId === input.staffId)
        throw new AppError(403, "FORBIDDEN", "Ask another member of staff to do this for you.");
      const lesson = await catalogueAdmin.findLessonById(input.lessonId);
      if (lesson?.quiz === undefined) throw notFound();
      const grants = await attempts.listGrants(input.userId, input.lessonId);
      if (history.some((a) => a.passed) || history.length < lesson.quiz.maxAttempts + grants.length)
        throw new AppError(409, "NOT_LOCKED", "This learner can still attempt, or has passed.");
      if (grants.length >= MAX_QUIZ_GRANTS)
        throw new AppError(409, "GRANT_LIMIT", "No more extra tries can be given for this quiz.");
      const at = now();
      const saved = await attempts.addGrant({
        userId: input.userId,
        courseId,
        lessonId: input.lessonId,
        grantNumber: grants.length + 1,
        reason: input.reason,
        grantedBy: input.staffId,
        grantedAt: at,
        opensAt: new Date(at.getTime() + GRANT_WAIT_MS),
      });
      if (saved === null) throw new AppError(409, "CONFLICT", "An extra try was just given.");
      await audit.append({
        at,
        actorId: input.staffId,
        action: "admin.quiz.grant",
        requestId: input.ctx.requestId,
        ipPrefix: ipPrefix(input.ctx.ip),
        outcome: "success",
        meta: { targetType: "user", targetId: input.userId, detail: `lesson ${input.lessonId}` },
      });
      await tell(
        input.userId,
        courseId,
        input.lessonId,
        "quiz_reopened",
        `${input.lessonId}:${String(saved.grantNumber)}`,
      );
      return { opensAt: saved.opensAt };
    },

    async submitQuiz(
      userId: string,
      courseSlug: string,
      lessonSlug: string,
      input: { idempotencyKey: string; answers: Record<string, string[]> },
      ctx: RequestContext,
    ): Promise<QuizSubmitResult> {
      const { course, lesson, enrolment } = await courses.authorise(userId, courseSlug, lessonSlug);
      const quiz = lesson.quiz;
      if (lesson.kind !== "quiz" || quiz === undefined) throw notFound();
      unlockedOrThrow(enrolment);

      const problems = answerProblems(quiz, input.answers);
      if (problems.length > 0)
        throw new AppError(
          422,
          "VALIDATION_ERROR",
          "Check your answers.",
          problems.map((p) => ({ path: p.questionId ?? "answers", message: p.message })),
        );

      for (let tries = 0; tries < MAX_CONFLICT_RETRIES; tries += 1) {
        const [history, grants] = await Promise.all([
          attempts.listForLesson(userId, lesson.id),
          attempts.listGrants(userId, lesson.id),
        ]);
        // A replay is answered from the stored attempt, even when the cap has been reached since.
        const replay = history.find((a) => a.idempotencyKey === input.idempotencyKey);
        if (replay !== undefined) {
          if (replay.passed)
            await courses.recordAssessedCompletion(userId, course.id, lesson.id, ctx);
          return {
            result: toAttemptResult(replay),
            quizState: toQuizState(quiz, history, grants, now()),
            replayed: true,
          };
        }
        if (history.some((a) => a.passed))
          throw new AppError(409, "QUIZ_ALREADY_PASSED", "You have already passed this quiz.");
        if (history.length >= quiz.maxAttempts + grants.length)
          throw new AppError(
            409,
            "ATTEMPTS_EXHAUSTED",
            "You have used every attempt for this quiz.",
          );

        const grant =
          history.length >= quiz.maxAttempts
            ? grants[history.length - quiz.maxAttempts]
            : undefined;
        if (grant !== undefined && grant.opensAt > now())
          throw new AppError(409, "ATTEMPT_NOT_OPEN", "Your extra try is not open yet.");

        const grade = gradeQuiz(quiz, input.answers);
        try {
          const saved = await attempts.create({
            userId,
            courseId: course.id,
            lessonId: lesson.id,
            attemptNumber: history.length + 1,
            idempotencyKey: input.idempotencyKey,
            answers: input.answers,
            scorePercent: grade.scorePercent,
            passed: grade.passed,
            incorrectQuestionIds: grade.incorrectQuestionIds,
            submittedAt: now(),
          });
          if (saved.attempt.passed)
            await courses.recordAssessedCompletion(userId, course.id, lesson.id, ctx);
          const after = await attempts.listForLesson(userId, lesson.id);
          return {
            result: toAttemptResult(saved.attempt),
            quizState: toQuizState(quiz, after, grants, now()),
            replayed: saved.replayed,
          };
        } catch (e) {
          if (e instanceof AttemptConflictError) continue; // another request took this number: count again
          throw e;
        }
      }
      throw new AppError(409, "CONFLICT", "Please try again.");
    },

    async submitAssignment(
      userId: string,
      courseSlug: string,
      lessonSlug: string,
      input: { text?: string | undefined; link?: string | undefined },
    ): Promise<SubmissionDto> {
      const { course, lesson, enrolment } = await courses.authorise(userId, courseSlug, lessonSlug);
      const spec = lesson.assignment;
      if (lesson.kind !== "assignment" || spec === undefined) throw notFound();
      unlockedOrThrow(enrolment);
      if (spec.submission === "text" && input.link !== undefined)
        throw new AppError(422, "VALIDATION_ERROR", "This assignment takes written answers only.", [
          { path: "link", message: "Write your answer instead of adding a link." },
        ]);
      if (spec.submission === "link" && input.text !== undefined)
        throw new AppError(422, "VALIDATION_ERROR", "This assignment takes a link only.", [
          { path: "text", message: "Add a link instead of writing an answer." },
        ]);
      const saved = await submissions.save({
        userId,
        courseId: course.id,
        lessonId: lesson.id,
        text: input.text,
        link: input.link,
        now: now(),
      });
      if (saved === null)
        throw new AppError(409, "ALREADY_ACCEPTED", "Your work was already accepted.");
      return toSubmissionDto(saved);
    },

    /** Staff queue. `courseIds` limits it to the reviewer's own courses; undefined means every course. */
    async reviewQueue(query: {
      courseIds?: string[] | undefined;
      userIds?: string[] | undefined;
      status?: AssignmentSubmission["status"] | undefined;
      page: number;
      pageSize: number;
    }) {
      const page = await submissions.listQueue(query);
      const items: ReviewItemDto[] = [];
      for (const s of page.items) {
        const [learner, lesson, course] = await Promise.all([
          deps.users.findById(s.userId),
          catalogueAdmin.findLessonById(s.lessonId),
          catalogue.findCoursesByIds([s.courseId]).then((c) => c[0]),
        ]);
        if (lesson === null || course === undefined) continue;
        items.push({
          id: s.id,
          status: s.status,
          learnerName: learner?.displayName ?? "(removed account)",
          course: { id: course.id, slug: course.slug, title: course.title },
          lesson: {
            id: lesson.id,
            title: lesson.title,
            instructions: lesson.assignment?.instructions ?? "",
          },
          ...(s.text === undefined ? {} : { text: s.text }),
          ...(s.link === undefined ? {} : { link: s.link }),
          ...(s.feedback === undefined ? {} : { feedback: s.feedback }),
          revision: s.revision,
          submittedAt: s.submittedAt.toISOString(),
          ...(s.reviewedAt === undefined ? {} : { reviewedAt: s.reviewedAt.toISOString() }),
        });
      }
      return { ...page, items };
    },

    /**
     * Records a decision. A reviewer outside `scope` gets "not found", as for any course that is not theirs.
     * Accepting finishes the lesson for the learner; asking for a revision takes the credit back if it was given.
     */
    async review(input: {
      reviewerId: string;
      scope: string[] | undefined;
      submissionId: string;
      decision: "accepted" | "needs_revision";
      feedback?: string | undefined;
      ctx: RequestContext;
    }): Promise<AssignmentSubmission> {
      const found = await submissions.findById(input.submissionId);
      if (found === null || (input.scope !== undefined && !input.scope.includes(found.courseId)))
        throw notFound();
      if (input.decision === "needs_revision" && (input.feedback ?? "").trim() === "")
        throw new AppError(422, "VALIDATION_ERROR", "Tell the learner what to change.", [
          { path: "feedback", message: "Add a short note so the learner knows what to improve." },
        ]);
      const at = now();
      const saved = await submissions.review(found.id, {
        status: input.decision,
        feedback: input.feedback,
        by: input.reviewerId,
        at,
      });
      if (saved === null) throw notFound();
      if (input.decision === "accepted")
        await courses.recordAssessedCompletion(
          found.userId,
          found.courseId,
          found.lessonId,
          input.ctx,
        );
      else await courses.refreshCompletion(found.userId, found.courseId, input.ctx);
      await audit.append({
        at,
        actorId: input.reviewerId,
        action: "admin.assignment.review",
        requestId: input.ctx.requestId,
        ipPrefix: ipPrefix(input.ctx.ip),
        outcome: "success",
        meta: { targetType: "assignment", targetId: found.id, detail: input.decision },
      });
      await tell(
        found.userId,
        found.courseId,
        found.lessonId,
        input.decision === "accepted" ? "assignment_accepted" : "assignment_revision",
        // Each decision is its own event, also a second one about the same revision.
        `${found.id}:${String(saved.revision)}:${String(at.getTime())}`,
      );
      return saved;
    },
  };
}

export type AssessmentsService = ReturnType<typeof createAssessmentsService>;
