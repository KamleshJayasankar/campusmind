import crypto from "crypto";
import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { pool } from "../../db";
import { requireAuth } from "../../middleware/auth";
import { rateLimit } from "../../middleware/rateLimit";

export const authRouter = Router();

const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(100),
  departmentSlug: z.string().min(1),
});

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

function signToken(user: { id: string; role: string; department_id: string | null }) {
  const expiresIn = (process.env.JWT_EXPIRES_IN?.trim() || "1h") as jwt.SignOptions["expiresIn"];
  return jwt.sign(
    { id: user.id, role: user.role, departmentId: user.department_id },
    process.env.JWT_SECRET!,
    { expiresIn }
  );
}

authRouter.post("/register", rateLimit({ name: "register", limit: 10, windowSeconds: 60 }), async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten().fieldErrors });
  }
  const { name, email, password, departmentSlug } = parsed.data;

  const dept = await pool.query("SELECT id FROM departments WHERE slug = $1", [departmentSlug]);
  if (dept.rowCount === 0) {
    return res.status(400).json({ error: "Unknown department" });
  }

  const passwordHash = await bcrypt.hash(password, 10);
  try {
    const result = await pool.query(
      `INSERT INTO users (department_id, email, name, password_hash)
       VALUES ($1, lower($2), $3, $4)
       RETURNING id, name, email, role, department_id`,
      [dept.rows[0].id, email, name, passwordHash]
    );
    const user = result.rows[0];
    return res.status(201).json({ token: signToken(user), user });
  } catch (err: any) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "Email already registered" });
    }
    throw err;
  }
});

authRouter.post("/login", rateLimit({ name: "login", limit: 10, windowSeconds: 60 }), async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid input" });
  }
  const { email, password } = parsed.data;

  const result = await pool.query(
    "SELECT id, name, email, role, department_id, password_hash FROM users WHERE email = lower($1)",
    [email]
  );
  const user = result.rows[0];
  const ok = user && (await bcrypt.compare(password, user.password_hash));
  if (!ok) {
    return res.status(401).json({ error: "Invalid email or password" });
  }

  const { password_hash, ...safeUser } = user;
  return res.json({ token: signToken(user), user: safeUser });
});

const DEMO_EMAIL = (process.env.DEMO_USER_EMAIL ?? "demo@campusmind.app").trim().toLowerCase();
const DEMO_NAME = "Demo Student";

authRouter.post("/demo", rateLimit({ name: "demo", limit: 20, windowSeconds: 60 }), async (_req, res) => {
  if (process.env.ENABLE_DEMO_ACCOUNT === "false") {
    return res.status(404).json({ error: "Demo account is disabled" });
  }

  let existing = await pool.query(
    "SELECT id, name, email, role, department_id FROM users WHERE email = lower($1)",
    [DEMO_EMAIL]
  );

  if (existing.rowCount === 0) {
    const preferredSlug = process.env.DEMO_DEPARTMENT_SLUG?.trim();
    const dept = preferredSlug
      ? await pool.query("SELECT id FROM departments WHERE slug = $1", [preferredSlug])
      : { rowCount: 0, rows: [] as { id: string }[] };
    const fallbackDept =
      dept.rowCount && dept.rowCount > 0
        ? dept
        : await pool.query("SELECT id FROM departments ORDER BY name LIMIT 1");

    if (!fallbackDept.rowCount) {
      return res.status(503).json({ error: "Demo account is not available yet." });
    }

    const randomPassword = crypto.randomBytes(32).toString("hex");
    const passwordHash = await bcrypt.hash(randomPassword, 10);
    await pool.query(
      `INSERT INTO users (department_id, email, name, password_hash, role)
       VALUES ($1, lower($2), $3, $4, 'student')
       ON CONFLICT (email) DO NOTHING`,
      [fallbackDept.rows[0].id, DEMO_EMAIL, DEMO_NAME, passwordHash]
    );

    existing = await pool.query(
      "SELECT id, name, email, role, department_id FROM users WHERE email = lower($1)",
      [DEMO_EMAIL]
    );
  }

  const user = existing.rows[0];
  if (!user) {
    return res.status(503).json({ error: "Could not prepare demo account." });
  }
  if (user.role !== "student") {
    return res.status(403).json({ error: "Demo account is unavailable." });
  }

  return res.json({ token: signToken(user), user });
});

authRouter.get("/me", requireAuth, (req, res) => {
  const user = req.user!;
  return res.json({
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      department_id: user.departmentId,
    },
  });
});
