import request from "supertest";
import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { pool } from "../src/db";
import { createDepartment, createUser, ensureTimeLeftInMinute, resetState } from "./helpers";

const newUser = {
  name: "Asha Kumar",
  email: "asha@example.com",
  password: "password123",
  departmentSlug: "csbs",
};

describe("auth", () => {
  beforeEach(async () => {
    await resetState();
    await createDepartment("csbs", "CSBS");
  });

  it("registers a student and returns a token", async () => {
    const res = await request(app).post("/auth/register").send(newUser);
    expect(res.status).toBe(201);
    expect(res.body.token).toEqual(expect.any(String));
    expect(res.body.user).toMatchObject({ email: "asha@example.com", role: "student" });
    expect(res.body.user.password_hash).toBeUndefined();
  });

  it("ignores a role sent by the client", async () => {
    const res = await request(app).post("/auth/register").send({ ...newUser, role: "admin" });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe("student");
  });

  it("rejects a duplicate email", async () => {
    await request(app).post("/auth/register").send(newUser);
    const res = await request(app).post("/auth/register").send({ ...newUser, email: "ASHA@example.com" });
    expect(res.status).toBe(409);
  });

  it("rejects short passwords, whitespace-only names, and unknown departments", async () => {
    const short = await request(app).post("/auth/register").send({ ...newUser, password: "short" });
    expect(short.status).toBe(400);
    const blankName = await request(app).post("/auth/register").send({ ...newUser, name: "   " });
    expect(blankName.status).toBe(400);
    const unknown = await request(app).post("/auth/register").send({ ...newUser, departmentSlug: "nope" });
    expect(unknown.status).toBe(400);
  });

  it("logs in with the right password and rejects the wrong one", async () => {
    await request(app).post("/auth/register").send(newUser);
    const ok = await request(app).post("/auth/login").send({ email: newUser.email, password: newUser.password });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toEqual(expect.any(String));
    const bad = await request(app).post("/auth/login").send({ email: newUser.email, password: "wrong-password" });
    expect(bad.status).toBe(401);
  });

  it("returns the current user on /auth/me and rejects bad tokens", async () => {
    const registered = await request(app).post("/auth/register").send(newUser);
    const me = await request(app).get("/auth/me").set("Authorization", `Bearer ${registered.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe("asha@example.com");

    expect((await request(app).get("/auth/me")).status).toBe(401);
    expect((await request(app).get("/auth/me").set("Authorization", "Bearer not-a-token")).status).toBe(401);
  });

  it("uses the user's current role from the database and rejects deleted users", async () => {
    const faculty = await createUser({ email: "f@example.com", departmentSlug: "csbs", role: "faculty" });
    await pool.query("UPDATE users SET role = 'student' WHERE id = $1", [faculty.id]);

    const upload = await request(app)
      .post("/documents")
      .set("Authorization", `Bearer ${faculty.token}`)
      .attach("file", Buffer.from("%PDF-1.4"), { filename: "a.pdf", contentType: "application/pdf" });
    expect(upload.status).toBe(403);

    await pool.query("DELETE FROM users WHERE id = $1", [faculty.id]);
    const me = await request(app).get("/auth/me").set("Authorization", `Bearer ${faculty.token}`);
    expect(me.status).toBe(401);
  });

  it("creates and reuses a student-only demo account", async () => {
    const first = await request(app).post("/auth/demo");
    expect(first.status).toBe(200);
    expect(first.body.token).toEqual(expect.any(String));
    expect(first.body.user).toMatchObject({
      email: "demo@campusmind.app",
      name: "Demo Student",
      role: "student",
    });

    const second = await request(app).post("/auth/demo");
    expect(second.status).toBe(200);
    expect(second.body.user.id).toBe(first.body.user.id);

    const upload = await request(app)
      .post("/documents")
      .set("Authorization", `Bearer ${first.body.token}`)
      .attach("file", Buffer.from("%PDF-1.4"), { filename: "a.pdf", contentType: "application/pdf" });
    expect(upload.status).toBe(403);
  });

  it("refuses to mint a demo token if the demo email was promoted", async () => {
    await request(app).post("/auth/demo");
    await pool.query("UPDATE users SET role = 'admin' WHERE email = 'demo@campusmind.app'");
    const res = await request(app).post("/auth/demo");
    expect(res.status).toBe(403);
  });

  it("returns 404 when demo account is disabled", async () => {
    process.env.ENABLE_DEMO_ACCOUNT = "false";
    try {
      const res = await request(app).post("/auth/demo");
      expect(res.status).toBe(404);
    } finally {
      delete process.env.ENABLE_DEMO_ACCOUNT;
    }
  });

  it("returns 503 when no departments exist for the demo account", async () => {
    await pool.query("TRUNCATE users, departments CASCADE");
    const res = await request(app).post("/auth/demo");
    expect(res.status).toBe(503);
  });

  it("issues JWTs with a 1-hour expiry by default", async () => {
    const res = await request(app).post("/auth/register").send(newUser);
    expect(res.status).toBe(201);
    const decoded = jwt.decode(res.body.token) as { iat?: number; exp?: number } | null;
    expect(decoded?.iat).toEqual(expect.any(Number));
    expect(decoded?.exp).toEqual(expect.any(Number));
    expect(decoded!.exp! - decoded!.iat!).toBe(3600);
  });

  it("rate limits repeated login attempts", async () => {
    await ensureTimeLeftInMinute();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await request(app).post("/auth/login").send({ email: newUser.email, password: "guess" });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
  }, 20000);
});
