import { isActive } from "./users.types.js";
import type { User } from "./users.types.js";

/**
 * Whether to send optional email (reminders, coursework and application updates) to this person. The "Email" switch
 * on the Privacy tab controls exactly this. Security and account mail, mail the person asked for by name (internship
 * alerts have their own switch) and the confirmation that an application arrived are not asked here.
 */
export const wantsEmail = (user: User | null): user is User =>
  user !== null && isActive(user) && user.notifications.email;
