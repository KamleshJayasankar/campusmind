import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { addDocument, createDepartment, createUser, resetState } from "./helpers";

describe("admin analytics", () => {
  let studentToken: string;
  let facultyToken: string;
  let adminToken: string;

  beforeEach(async () => {
    await resetState();
    const csbsId = await createDepartment("csbs", "CSBS");
    await addDocument({ departmentId: csbsId, title: "CSBS Rules" });
    await addDocument({ departmentId: csbsId, title: "Broken Scan", status: "failed" });

    studentToken = (await createUser({ email: "s@example.com", departmentSlug: "csbs", role: "student" })).token;
    facultyToken = (await createUser({ email: "f@example.com", departmentSlug: "csbs", role: "faculty" })).token;
    adminToken = (await createUser({ email: "a@example.com", departmentSlug: "csbs", role: "admin" })).token;
  });

  it("requires authentication", async () => {
    const res = await request(app).get("/analytics");
    expect(res.status).toBe(401);
  });

  it("restricts analytics to admins only", async () => {
    expect((await request(app).get("/analytics").set("Authorization", `Bearer ${studentToken}`)).status).toBe(403);
    expect((await request(app).get("/analytics").set("Authorization", `Bearer ${facultyToken}`)).status).toBe(403);
  });

  it("aggregates counts, refusal rate, feedback, and unanswered questions", async () => {
    const answered = await request(app)
      .post("/chat")
      .set("Authorization", `Bearer ${studentToken}`)
      .send({ question: "How much attendance do I need?" });
    expect(answered.status).toBe(200);

    const refused = await request(app)
      .post("/chat")
      .set("Authorization", `Bearer ${studentToken}`)
      .send({ question: "Something unrelated to campus docs" });
    expect(refused.status).toBe(200);

    await request(app)
      .patch(`/chat/${answered.body.chatId}/messages/${answered.body.messageId}/feedback`)
      .set("Authorization", `Bearer ${studentToken}`)
      .send({ feedback: -1 });

    const res = await request(app).get("/analytics").set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.overview).toMatchObject({
      totalUsers: 3,
      totalDocuments: 2,
      readyDocuments: 1,
      failedDocuments: 1,
      totalChats: 2,
      totalQuestions: 2,
      refusedAnswers: 1,
      refusalRate: 0.5,
      feedbackHelpful: 0,
      feedbackNotHelpful: 1,
    });
    expect(res.body.documentsByDepartment).toEqual([
      { name: "CSBS", slug: "csbs", count: 2, readyCount: 1, failedCount: 1 },
    ]);
    expect(res.body.recentUnanswered).toHaveLength(1);
    expect(res.body.recentUnanswered[0].question).toBe("Something unrelated to campus docs");
    expect(res.body.recentNegativeFeedback).toHaveLength(1);
    expect(res.body.recentNegativeFeedback[0].question).toBe("How much attendance do I need?");
  });
});
