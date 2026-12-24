const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export type Role = "student" | "faculty" | "admin";

export type User = {
  id: string;
  name: string;
  email: string;
  role: Role;
  department_id: string | null;
};

export type Source = {
  index: number;
  documentId: string;
  title: string;
  page: number | null;
  score: number;
  snippet: string;
};

export type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources: Source[];
};

export type ChatSummary = { id: string; title: string | null };

export type DocumentItem = {
  id: string;
  title: string;
  filename: string;
  visibility: "department" | "college";
  status: "uploaded" | "processing" | "ready" | "failed";
  error_message: string | null;
  page_count: number | null;
  created_at: string;
  can_manage?: boolean;
};

export type Department = { id: string; name: string; slug: string };

export const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const TOKEN_KEY = "token";
const LAST_ACTIVITY_KEY = "lastActivityAt";

export const getToken = () =>
  typeof window === "undefined" ? null : window.localStorage.getItem(TOKEN_KEY);

export const recordActivity = (timestamp = Date.now()) => {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(LAST_ACTIVITY_KEY, String(timestamp));
};

export const getLastActivity = (): number | null => {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(LAST_ACTIVITY_KEY);
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

export const isSessionIdleExpired = (now = Date.now()): boolean => {
  if (typeof window === "undefined") return false;
  if (!getToken()) return false;
  const last = getLastActivity();
  if (last === null) {
    // Existing sessions created before idle tracking start counting from now.
    recordActivity(now);
    return false;
  }
  return now - last >= IDLE_TIMEOUT_MS;
};

export const setToken = (token: string) => {
  window.localStorage.setItem(TOKEN_KEY, token);
  recordActivity();
};

export const clearToken = () => {
  window.localStorage.removeItem(TOKEN_KEY);
  window.localStorage.removeItem(LAST_ACTIVITY_KEY);
};

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const UNAUTHORIZED_EVENT = "campusmind:unauthorized";

const isPublicAuthPath = (path: string) =>
  path.startsWith("/auth/login") ||
  path.startsWith("/auth/register") ||
  path.startsWith("/auth/demo");

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  const token = getToken();
  const publicAuth = isPublicAuthPath(path);

  if (token && !publicAuth && typeof window !== "undefined") {
    if (isSessionIdleExpired()) {
      clearToken();
      window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT, { detail: { reason: "inactive" } }));
      throw new ApiError(401, "You were logged out due to inactivity.");
    }
    recordActivity();
  }

  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (options.body && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(`${API_URL}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    if (res.status === 401 && token && typeof window !== "undefined" && !publicAuth) {
      clearToken();
      window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT, { detail: { reason: "expired" } }));
    }
    const message =
      typeof data.error === "string"
        ? data.error
        : data.error
          ? Object.values(data.error).flat().join(", ")
          : "Request failed";
    throw new ApiError(res.status, message);
  }
  return data as T;
}
