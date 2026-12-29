import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createMemoryRateStore } from "../../core/security/rateStore.js";
import { buildTestApp, validContact } from "../../testing/fixtures.js";
import { memoryLeads } from "../../testing/memory.growth.js";
import { memoryMailer, memoryUsers } from "../../testing/memory.js";
import { templates } from "../auth/mailTemplates.js";
import type { Role } from "../users/users.types.js";
import { ACKS_PER_RECIPIENT } from "./leads.ack.js";
import { createLeadDigest } from "./leads.digest.js";
import { REPLY_WORKING_DAYS, digestWindow, replyCutoff } from "./leads.times.js";

/** The acknowledgement is not awaited by the request, so give it a turn of the event loop. */
const settle = () => new Promise((r) => setImmediate(r));
const env = { RATE_LIMIT_LEADS_PER_HOUR: "1000" };

async function submit(t: ReturnType<typeof buildTestApp>, extra: Record<string, unknown> = {}) {
  const res = await request(t.app)
    .post("/api/v1/leads")
    .send({ ...validContact, ...extra });
  await settle();
  return res;
}
const acks = (t: ReturnType<typeof buildTestApp>) =>
  t.mailer.sent.filter((m) => m.kind === "lead_received").map((m) => m.to);

describe("S1: acknowledging enquiries", () => {
  it("mails the address once per enquiry", async () => {
    const t = buildTestApp({ env });
    await submit(t);
    expect(acks(t)).toEqual(["ada@example.rw"]);
  });

  it("carries no typed text and states the doc 20 reply target", () => {
    const mail = templates.leadReceived();
    const all = `${mail.subject} ${mail.text} ${mail.html}`;
    for (const typed of [validContact.fullName, validContact.message])
      expect(all).not.toContain(typed);
    expect(all).toContain(`within ${String(REPLY_WORKING_DAYS)} working days`);
    // The template takes no arguments, so there is no way to pass typed text into it.
    expect(templates.leadReceived).toHaveLength(0);
    const web = readFileSync(resolve("../frontend/src/lib/support.ts"), "utf8");
    expect(web).toContain(`firstReplyWorkingDays: ${String(REPLY_WORKING_DAYS)}`);
  });

  it("caps a flooded mailbox, including its plus-tag and Gmail-dot spellings", async () => {
    const t = buildTestApp({ env });
    const spellings = ["vic@gmail.com", "v.ic@gmail.com", "vic+1@gmail.com", "VIC@googlemail.com"];
    for (const email of [...spellings, ...spellings]) await submit(t, { email });
    expect(acks(t)).toHaveLength(ACKS_PER_RECIPIENT);
    expect(t.stored).toHaveLength(8); // every enquiry is still kept
  });

  it("caps the day's total, and a flood on one address does not use it up", async () => {
    const t = buildTestApp({ env: { ...env, LEAD_ACK_DAILY_LIMIT: "3" } });
    for (let i = 0; i < 6; i += 1) await submit(t, { email: "one@example.rw" });
    for (const n of ["b", "c", "d"]) await submit(t, { email: `${n}@example.rw` });
    expect(acks(t)).toEqual(["one@example.rw", "one@example.rw", "b@example.rw"]);
  });

  it("sends nothing for a honeypot hit, or when switched off", async () => {
    const t = buildTestApp({ env });
    await submit(t, { website: "http://spam.example" });
    expect(acks(t)).toEqual([]);
    const off = buildTestApp({ env: { ...env, LEAD_ACK_DAILY_LIMIT: "0" } });
    await submit(off);
    expect(acks(off)).toEqual([]);
  });

  it("answers the same whether the mail went, was capped, was a bot, or failed", async () => {
    const t = buildTestApp({ env });
    const answers = [await submit(t), await submit(t), await submit(t)];
    answers.push(await submit(t, { website: "x" }));
    const broken = buildTestApp({
      env,
      rateStore: {
        ...createMemoryRateStore(),
        hit: (key) =>
          key.startsWith("mail-lead-ack")
            ? Promise.reject(new Error("store down"))
            : Promise.resolve({ hits: 1, resetAt: new Date(Date.now() + 1000) }),
      },
    });
    answers.push(await submit(broken));
    expect(new Set(answers.map((a) => `${String(a.status)} ${a.text}`)).size).toBe(1);
    expect(answers[0]?.status).toBe(201);
  });
});

// 2027-03-24 is a Wednesday. 05:00 UTC is 07:00 in Kigali.
const AT = (iso: string) => new Date(iso);

describe("S2: reply times and the digest window", () => {
  it("counts two Kigali working days back, skipping the weekend", () => {
    expect(replyCutoff(AT("2027-03-24T10:00:00Z"))).toEqual(AT("2027-03-22T10:00:00Z"));
    // Monday: back to Thursday. Tuesday: back to Friday.
    expect(replyCutoff(AT("2027-03-29T10:00:00Z"))).toEqual(AT("2027-03-25T10:00:00Z"));
    expect(replyCutoff(AT("2027-03-30T10:00:00Z"))).toEqual(AT("2027-03-26T10:00:00Z"));
    // 23:00 UTC on Friday is already Saturday in Kigali, so it does not count as a working day.
    expect(replyCutoff(AT("2027-03-29T23:00:00Z"))).toEqual(AT("2027-03-25T23:00:00Z"));
  });

  it("opens at 07:00 Kigali and covers exactly one day", () => {
    expect(digestWindow(AT("2027-03-24T04:59:00Z"))).toBeNull();
    const window = {
      day: "2027-03-24",
      from: AT("2027-03-23T05:00:00Z"),
      to: AT("2027-03-24T05:00:00Z"),
    };
    expect(digestWindow(AT("2027-03-24T05:00:00Z"))).toEqual(window);
    expect(digestWindow(AT("2027-03-24T21:59:00Z"))).toEqual(window);
  });
});

function digestSetup() {
  const leads = memoryLeads();
  const users = memoryUsers();
  const mailer = memoryMailer();
  const store = createMemoryRateStore(() => AT("2027-03-24T06:00:00Z"));
  const person = async (email: string, roles: Role[], extra: Record<string, unknown> = {}) => {
    const user = await users.create({
      email,
      passwordHash: "",
      displayName: email,
      roles,
      ageBracket: "16_plus",
      consents: [],
      emailVerifiedAt: AT("2027-01-01T00:00:00Z"),
    });
    users.all.set(user.id, { ...user, ...extra });
    return user;
  };
  const lead = async (createdAt: string, extra: Record<string, unknown> = {}) => {
    await leads.create({
      kind: "contact",
      fullName: "Secret Sender",
      email: "secret@example.rw",
      message: "Private words",
      consent: { privacyNoticeVersion: "2026-11", acceptedAt: AT(createdAt) },
      retainUntil: AT("2029-01-01T00:00:00Z"),
    });
    Object.assign(leads.rows.at(-1) ?? {}, { createdAt: AT(createdAt), ...extra });
  };
  const digest = () =>
    createLeadDigest({ leads, users, store, mailer, now: () => AT("2027-03-24T06:00:00Z") });
  const mails = () => mailer.sent.filter((m) => m.kind === "lead_digest");
  return { person, lead, digest, mails };
}

describe("S2: the staff digest", () => {
  it("goes only to people who can read leads and have not switched it off", async () => {
    const t = digestSetup();
    await t.person("admin@example.rw", ["admin"]);
    await t.person("support@example.rw", ["support", "admin"]);
    await t.person("editor@example.rw", ["editor"]);
    await t.person("learner@example.rw", ["learner"]);
    await t.person("off@example.rw", ["support"], {
      notifications: { email: true, inApp: true, push: false, leadDigest: false },
    });
    await t.person("gone@example.rw", ["support"], { suspendedAt: AT("2027-03-01T00:00:00Z") });
    await t.person("paused@example.rw", ["support"], {
      deactivatedAt: AT("2027-03-01T00:00:00Z"),
    });
    await t.lead("2027-03-23T09:00:00Z");
    expect(await t.digest().run()).toBe(2);
    expect(
      t
        .mails()
        .map((m) => m.to)
        .sort(),
    ).toEqual(["admin@example.rw", "support@example.rw"]);
    expect(t.mails()[0]?.detail).toBe('{"contact":1}');
  });

  it("sends one mail however often and on however many instances it runs", async () => {
    const t = digestSetup();
    await t.person("admin@example.rw", ["admin"]);
    await t.lead("2027-03-23T09:00:00Z");
    const results = await Promise.all([t.digest().run(), t.digest().run()]);
    expect(results.reduce((a, b) => a + b)).toBe(1);
    expect(await t.digest().run()).toBe(0);
    expect(t.mails()).toHaveLength(1);
  });

  it("sends nothing when the day had no enquiry, ignoring spam and other days", async () => {
    const t = digestSetup();
    await t.person("admin@example.rw", ["admin"]);
    await t.lead("2027-03-22T09:00:00Z"); // the day before
    await t.lead("2027-03-24T05:00:00Z"); // at the edge: belongs to tomorrow's digest
    await t.lead("2027-03-23T09:00:00Z", { status: "spam" });
    expect(await t.digest().run()).toBe(0);
  });

  it("writes counts and a console link, never what a visitor typed", () => {
    const mail = templates.leadDigest(
      { contact: 2, service_request: 1, "<script>": 9 },
      "https://app.example.rw/admin/leads",
    );
    expect(mail.text).toContain("Contact messages: 2. Service requests: 1.");
    expect(mail.text).toContain("https://app.example.rw/admin/leads");
    expect(mail.text).not.toContain("<script>");
  });
});
