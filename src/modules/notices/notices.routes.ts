import type { RequestHandler } from "express";
import { Router } from "express";
import { z } from "zod";
import { MAX_PAGE_SIZE } from "../../core/page.js";
import type { SessionCookieConfig } from "../../core/http/cookies.js";
import { authLocals, requireAuth } from "../auth/auth.middleware.js";
import type { AuthService } from "../auth/auth.service.js";
import type { NoticesService } from "./notices.service.js";

interface Deps {
  auth: AuthService;
  cookie: SessionCookieConfig;
  notices: NoticesService;
  writeLimiter: RequestHandler;
}

const listQuery = z.strictObject({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
});

/** A person's own notices. Every call is scoped to the signed-in account; no id of another account is accepted. */
export function createNoticesRouter({ auth, cookie, notices, writeLimiter }: Deps): Router {
  const router = Router();
  const required = requireAuth(auth, cookie);

  router.get("/notices", required, async (req, res) => {
    const q = listQuery.parse(req.query);
    res.json(await notices.list(authLocals(res).user.id, q));
  });

  router.get("/notices/unread-count", required, async (_req, res) => {
    res.json({ unread: await notices.unreadCount(authLocals(res).user.id) });
  });

  router.post("/notices/read-all", required, writeLimiter, async (_req, res) => {
    await notices.markAllRead(authLocals(res).user.id);
    res.status(204).end();
  });

  router.post("/notices/:id/read", required, writeLimiter, async (req, res) => {
    const id = z.string().min(1).max(40).parse(req.params["id"]);
    await notices.markRead(authLocals(res).user.id, id);
    res.status(204).end();
  });

  return router;
}
