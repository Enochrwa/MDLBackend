import type { Logger } from "../../core/logger.js";
import { hashKey } from "../../core/security/rateStore.js";
import type { RateStore } from "../../core/security/rateStore.js";
import type { Mailer } from "../auth/mailer.js";
import { canonicalEmail } from "../referrals/referrals.disposable.js";

const DAY_MS = 24 * 60 * 60_000;
/** Acknowledgements one mailbox can receive in 24 hours, however many enquiries name it. */
export const ACKS_PER_RECIPIENT = 2;

interface Deps {
  mailer: Mailer;
  store: RateStore;
  secret: string;
  /** Acknowledgements sent in 24 hours across everyone. 0 switches them off. */
  dailyLimit: number;
  logger: Logger;
}

/**
 * The "we got your message" mail (Sprint 19, S1). Anyone can type any address into the public form, so the mail
 * is fixed text with nothing typed in it, and is capped per mailbox and per day across all API instances.
 */
export function createLeadAcknowledger({ mailer, store, secret, dailyLimit, logger }: Deps) {
  return async (email: string): Promise<void> => {
    if (dailyLimit === 0) return;
    // Plus-tags and Gmail dots are one mailbox, so they share one allowance.
    const mine = hashKey(secret, "mail-lead-ack", canonicalEmail(email));
    if ((await store.hit(mine, DAY_MS)).hits > ACKS_PER_RECIPIENT) return;
    // Counted second, so flooding one address does not use up everyone else's share.
    const { hits } = await store.hit("mail-lead-ack:all", DAY_MS);
    if (hits > dailyLimit) {
      if (hits === dailyLimit + 1)
        logger.warn({ dailyLimit }, "daily limit for enquiry acknowledgements reached");
      return;
    }
    await mailer.sendLeadReceived(email);
  };
}
