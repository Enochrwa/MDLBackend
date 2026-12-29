import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMongoRateStore, RateCounterModel } from "../../core/security/rateStore.mongo.js";
import { createMongoSubmissionRepository } from "../assessments/assessments.mongo.js";
import { SubmissionModel } from "../assessments/assessments.model.js";
import { CertificateModel } from "../certificates/certificates.model.js";
import { createMongoCertificateRepository } from "../certificates/certificates.mongo.js";
import { createMongoCatalogueAdminRepository } from "../courses/courses.admin.js";
import { CourseModel, EnrolmentModel } from "../courses/courses.model.js";
import { createMongoEnrolmentRepository } from "../courses/courses.mongo.js";
import { FeedbackModel } from "../feedback/feedback.model.js";
import { createMongoFeedbackRepository } from "../feedback/feedback.mongo.js";
import { UserModel } from "../users/users.model.js";
import { createMongoUserRepository } from "../users/users.mongo.js";
import { createLeadDigest } from "./leads.digest.js";
import { createMongoLeadAdminRepository } from "./leads.admin.js";
import { LeadModel } from "./leads.model.js";

/** Runs against a real MongoDB when MONGODB_TEST_URI is set (CI service container). Skipped otherwise. */
const uri = process.env["MONGODB_TEST_URI"];
const id = (): string => new mongoose.Types.ObjectId().toString();
const page = { page: 1, pageSize: 10 };

describe.skipIf(uri === undefined)("Sprint 19 repositories (integration)", () => {
  beforeAll(async () => {
    mongoose.set("sanitizeFilter", true);
    await mongoose.connect(uri as string, { dbName: `mdl_sprint19_${Date.now()}` });
    for (const m of [
      UserModel,
      LeadModel,
      EnrolmentModel,
      CertificateModel,
      SubmissionModel,
      FeedbackModel,
      CourseModel,
      RateCounterModel,
    ])
      await m.syncIndexes();
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it("finds people by the start of a name or email, as text, using the indexes", async () => {
    const users = createMongoUserRepository();
    const make = (email: string, displayName: string) =>
      users.create({
        email,
        displayName,
        passwordHash: "",
        roles: ["support"],
        ageBracket: "16_plus",
        consents: [],
        emailVerifiedAt: new Date(),
      });
    const a = await make("aline@example.rw", "Aline (a.*) Uwase");
    await make("bosco@example.rw", "Bosco Nkusi");
    const find = (q: string, email = true) => users.findIdsByPrefix(q, { email, limit: 10 });
    expect(await find("aline (a.*)")).toEqual([a.id]);
    expect(await find(".*")).toEqual([]);
    expect(await find("(a+)+$")).toEqual([]);
    expect(await find("ALINE@")).toEqual([a.id]);
    expect(await find("aline@", false)).toEqual([]);
    const plan = await UserModel.collection.find({ email: { $regex: "^aline" } }).explain();
    expect(JSON.stringify(plan)).toContain("IXSCAN");
  });

  it("applies each list search under sanitizeFilter, inside the other filters", async () => {
    const [me, other, mine, theirs] = [id(), id(), id(), id()];
    const at = new Date();

    const enrolments = createMongoEnrolmentRepository();
    const access = { state: "unlocked" as const };
    for (const [userId, courseId] of [
      [me, mine],
      [other, theirs],
    ])
      await EnrolmentModel.create({
        userId,
        courseId,
        status: "active",
        access,
        enrolledAt: at,
        lastActivityAt: at,
      });
    const enrolled = (userIds: string[], courseIds: string[]) =>
      enrolments.list({ ...page, match: { userIds, courseIds } }).then((p) => p.total);
    expect(await enrolled([me], [])).toBe(1);
    expect(await enrolled([], [theirs])).toBe(1);
    expect(await enrolled([], [])).toBe(0);

    const submissions = createMongoSubmissionRepository();
    for (const [userId, courseId] of [
      [me, mine],
      [me, theirs],
      [other, mine],
    ])
      await SubmissionModel.create({
        userId,
        courseId,
        lessonId: id(),
        status: "submitted",
        revision: 1,
        submittedAt: at,
        updatedAt: at,
      });
    const scoped = await submissions.listQueue({ ...page, courseIds: [mine], userIds: [me] });
    expect(scoped.total).toBe(1);

    const certificates = createMongoCertificateRepository();
    await certificates.create({
      publicId: "a".repeat(22),
      userId: me,
      courseId: mine,
      learnerName: "Aline Uwase",
      courseTitle: "Office skills",
      competencies: [],
      issuedAt: at,
    });
    const certs = (q: string, userIds: string[] = []) =>
      certificates.list({ ...page, q, userIds }).then((p) => p.total);
    expect(await certs("aline")).toBe(1);
    expect(await certs("office")).toBe(1);
    expect(await certs(".*")).toBe(0);
    expect(await certs("zzz", [me])).toBe(1);

    const feedback = createMongoFeedbackRepository();
    await feedback.create({
      userId: me,
      category: "idea",
      message: "More please",
      path: "/courses/x",
      createdAt: at,
    });
    const said = (q: string, userIds: string[] = []) =>
      feedback.list({ ...page, q, userIds }).then((p) => p.total);
    expect(await said("/courses")).toBe(1);
    expect(await said("/.*")).toBe(0);
    expect(await said("aline", [me])).toBe(1);
    expect(await said("aline", [other])).toBe(0);

    await CourseModel.collection.insertOne({ title: "Office (basics)", slug: "o" });
    const courses = createMongoCatalogueAdminRepository();
    expect(await courses.courseIdsByTitlePrefix("office (")).toHaveLength(1);
    expect(await courses.courseIdsByTitlePrefix(".*")).toHaveLength(0);
  });

  it("counts new and waiting leads, and two instances send one digest", async () => {
    const leads = createMongoLeadAdminRepository();
    const lead = (createdAt: string, status = "new") =>
      LeadModel.collection.insertOne({
        kind: "contact",
        status,
        createdAt: new Date(createdAt),
        retainUntil: new Date("2030-01-01T00:00:00Z"),
      });
    await lead("2027-03-23T09:00:00Z");
    await lead("2027-03-23T09:00:00Z", "spam");
    await lead("2027-03-15T09:00:00Z");
    const now = new Date("2027-03-24T06:00:00Z");
    expect(await leads.waitingCount(now)).toBe(1);
    expect((await leads.list({ ...page, waiting: true, now })).total).toBe(1);
    expect((await leads.list({ ...page, waiting: true, status: "contacted", now })).total).toBe(0);
    expect(
      await leads.countNewByKind(
        new Date("2027-03-23T05:00:00Z"),
        new Date("2027-03-24T05:00:00Z"),
      ),
    ).toEqual({ contact: 1 });

    const sent: string[] = [];
    const digest = () =>
      createLeadDigest({
        leads,
        users: createMongoUserRepository(),
        store: createMongoRateStore(() => now),
        mailer: {
          sendLeadDigest: (to: string) => Promise.resolve(void sent.push(to)),
        } as never,
        now: () => now,
      });
    await Promise.all([digest().run(), digest().run()]);
    await digest().run();
    expect(sent.sort()).toEqual(["aline@example.rw", "bosco@example.rw"]);
  });
});
