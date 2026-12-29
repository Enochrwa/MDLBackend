import { z } from "zod";
import { AppError } from "../../core/errors.js";
import { can } from "../auth/permissions.js";
import type { UserRepository } from "../users/users.repository.js";
import type { User } from "../users/users.types.js";

/** Most people one search may match. More than this and the results would be incomplete, so it is refused. */
export const MAX_SEARCH_PEOPLE = 1000;

/** The `q` of a staff list. Blank means "no search". */
export const searchQuery = z
  .string()
  .trim()
  .max(100)
  .transform((v) => (v === "" ? undefined : v))
  .optional();

/**
 * Accounts whose name (or email) starts with what was typed. Email is matched only for staff who may read users,
 * so an instructor cannot use a search to find out whether an address belongs to one of their learners.
 */
export async function matchPeople(
  users: UserRepository,
  q: string,
  staff: User,
): Promise<string[]> {
  const ids = await users.findIdsByPrefix(q, {
    email: can(staff.roles, "users:read"),
    limit: MAX_SEARCH_PEOPLE + 1,
  });
  if (ids.length > MAX_SEARCH_PEOPLE)
    throw new AppError(422, "SEARCH_TOO_BROAD", "Too many people match. Type a few more letters.");
  return ids;
}
