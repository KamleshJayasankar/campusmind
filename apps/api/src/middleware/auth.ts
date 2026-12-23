import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { pool } from "../db";

export type Role = "student" | "faculty" | "admin";

export type AuthUser = {
  id: string;
  name: string;
  email: string;
  role: Role;
  departmentId: string | null;
};

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Missing token" });
  }
  let userId: string;
  try {
    const payload = jwt.verify(header.slice(7), process.env.JWT_SECRET!, {
      algorithms: ["HS256"],
    });
    if (typeof payload !== "object" || payload === null || typeof payload.id !== "string") {
      return res.status(401).json({ error: "Invalid or expired token" });
    }
    userId = payload.id;
  } catch {
    return res.status(401).json({ error: "Invalid or expired token" });
  }

  const result = await pool.query(
    "SELECT id, name, email, role, department_id FROM users WHERE id = $1",
    [userId]
  );
  if (result.rowCount === 0) {
    return res.status(401).json({ error: "Invalid or expired token" });
  }
  const user = result.rows[0];
  req.user = {
    id: user.id as string,
    name: user.name as string,
    email: user.email as string,
    role: user.role as Role,
    departmentId: (user.department_id as string | null) ?? null,
  };
  next();
}

export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Forbidden" });
    }
    next();
  };
}
