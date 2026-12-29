import express, { Router } from "express";
import type { Request, Response } from "express";
import { z } from "zod";
import { AppError } from "../../core/errors.js";
import type { Application } from "./internships.types.js";

/**
 * Messages and the CV on one application (Sprint 21, docs/27). Both belong to the applicant: they are exported
 * and purged with the account. Under-18 applicants have no free-text channel with staff; they can only ask for
 * the interview to be moved, with a fixed sentence. Callers prove who they are before reaching this module.
 */
export const MAX_CV_BYTES = 2 * 1024 * 1024;
export const MAX_MESSAGES_FROM_APPLICANT = 30;
export const MOVE_REQUEST = "Please can we move the interview?";

export interface ThreadMessage {
  id: string;
  applicationId: string;
  /** The applicant, whoever wrote it: what export and purge go by. */
  userId: string;
  senderId: string;
  fromStaff: boolean;
  text: string;
  at: Date;
}
export interface CvInfo {
  size: number;
  uploadedAt: Date;
}

export interface ThreadRepository {
  list(applicationId: string): Promise<ThreadMessage[]>;
  add(message: Omit<ThreadMessage, "id">): Promise<ThreadMessage>;
  cvInfo(applicationId: string): Promise<CvInfo | null>;
  cvData(applicationId: string): Promise<Buffer | null>;
  putCv(applicationId: string, userId: string, data: Buffer, at: Date): Promise<void>;
  removeCv(applicationId: string): Promise<void>;
  exportFor(userId: string): Promise<{ messages: ThreadMessage[]; cvs: CvInfo[] }>;
  removeForUser(userId: string): Promise<number>;
}

interface Deps {
  repo: ThreadRepository;
  setAwaitingReply: (applicationId: string, value: boolean, now: Date) => Promise<void>;
  /** Tells the applicant there is something to read. Never carries the text. */
  tellApplicant: (application: Application, messageId: string) => Promise<void>;
  now?: () => Date;
}

const isClosed = (a: Application) => a.status === "rejected" || a.status === "withdrawn";

export function createThreadService({
  repo,
  setAwaitingReply,
  tellApplicant,
  now = () => new Date(),
}: Deps) {
  async function add(a: Application, senderId: string, fromStaff: boolean, text: string) {
    const message = await repo.add({
      applicationId: a.id,
      userId: a.userId,
      senderId,
      fromStaff,
      text,
      at: now(),
    });
    await setAwaitingReply(a.id, !fromStaff, message.at);
    if (fromStaff) await tellApplicant(a, message.id);
    return message;
  }

  async function mine(a: Application) {
    const sent = (await repo.list(a.id)).filter((m) => !m.fromStaff).length;
    if (sent >= MAX_MESSAGES_FROM_APPLICANT)
      throw new AppError(
        429,
        "TOO_MANY_MESSAGES",
        "You have sent the most messages one application allows.",
      );
  }

  const needAdult = (a: Application) => {
    if (a.under18)
      throw new AppError(403, "UNDER_18", "Messages are not available for applicants under 18.");
  };
  const needOpen = (a: Application) => {
    if (isClosed(a)) throw new AppError(409, "APPLICATION_CLOSED", "This application is closed.");
  };

  return {
    async view(a: Application, staff: boolean) {
      const [messages, cv] = await Promise.all([repo.list(a.id), repo.cvInfo(a.id)]);
      const open = !isClosed(a);
      return {
        // Staff names and ids stay out of what the applicant gets: a reply is from the team.
        messages: messages.map((m) => ({
          id: m.id,
          fromStaff: m.fromStaff,
          text: m.text,
          at: m.at.toISOString(),
        })),
        cv: cv === null ? null : { size: cv.size, uploadedAt: cv.uploadedAt.toISOString() },
        canReply: open && !a.under18,
        canUpload: !staff && open,
        canAskToMove: !staff && a.status === "interview",
      };
    },
    async fromStaff(a: Application, staffId: string, text: string) {
      needAdult(a);
      needOpen(a);
      await add(a, staffId, true, text);
    },
    async fromApplicant(a: Application, text: string) {
      needAdult(a);
      needOpen(a);
      await mine(a);
      await add(a, a.userId, false, text);
    },
    async askToMove(a: Application, note: string) {
      if (a.status !== "interview")
        throw new AppError(409, "NO_INTERVIEW", "There is no interview to move.");
      if (note !== "") needAdult(a);
      await mine(a);
      await add(a, a.userId, false, note === "" ? MOVE_REQUEST : `${MOVE_REQUEST} ${note}`);
    },
    async upload(a: Application, data: Buffer) {
      needOpen(a);
      // The content decides, not the name or the declared type.
      if (data.subarray(0, 5).toString("latin1") !== "%PDF-")
        throw new AppError(422, "NOT_A_PDF", "Upload your CV as a PDF file.");
      await repo.putCv(a.id, a.userId, data, now());
    },
    removeCv: (a: Application) => repo.removeCv(a.id),
    async cv(a: Application): Promise<Buffer> {
      const data = await repo.cvData(a.id);
      if (data === null) throw new AppError(404, "NOT_FOUND", "There is no CV here.");
      return data;
    },
  };
}
export type ThreadService = ReturnType<typeof createThreadService>;

const messageBody = z.strictObject({ text: z.string().trim().min(1).max(1000) });
const moveBody = z.strictObject({ text: z.string().trim().max(500).default("") });

/** Always a download, never rendered: an uploaded PDF is not scanned and is not trusted. */
export function sendCv(res: Response, applicationId: string, data: Buffer): void {
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="cv-${applicationId}.pdf"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.send(data);
}

export { messageBody };

interface RouterDeps {
  thread: ThreadService;
  /** Signed in, then the application only if it is theirs (404 otherwise). */
  required: express.RequestHandler;
  writeLimiter: express.RequestHandler;
  own: (req: Request, res: Response) => Promise<Application>;
}

/** The applicant's side, mounted on the public internships router. */
export function createApplicantThreadRouter({
  thread,
  required,
  writeLimiter,
  own,
}: RouterDeps): Router {
  const router = Router();
  const base = "/internships/applications/:id";
  router.get(`${base}/thread`, required, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(await thread.view(await own(req, res), false));
  });
  router.post(`${base}/messages`, required, writeLimiter, async (req, res) => {
    const { text } = messageBody.parse(req.body);
    await thread.fromApplicant(await own(req, res), text);
    res.status(201).end();
  });
  router.post(`${base}/reschedule`, required, writeLimiter, async (req, res) => {
    const { text } = moveBody.parse(req.body);
    await thread.askToMove(await own(req, res), text);
    res.status(201).end();
  });
  router.put(
    `${base}/cv`,
    required,
    writeLimiter,
    express.raw({ type: "application/pdf", limit: MAX_CV_BYTES }),
    async (req, res) => {
      const application = await own(req, res);
      await thread.upload(application, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
      res.status(204).end();
    },
  );
  router.delete(`${base}/cv`, required, writeLimiter, async (req, res) => {
    await thread.removeCv(await own(req, res));
    res.status(204).end();
  });
  router.get(`${base}/cv`, required, async (req, res) => {
    const application = await own(req, res);
    sendCv(res, application.id, await thread.cv(application));
  });
  return router;
}
