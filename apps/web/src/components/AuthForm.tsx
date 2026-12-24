"use client";

import Link from "next/link";
import { FormEvent, useEffect, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, Department, setToken } from "@/lib/api";

const noopSubscribe = () => () => {};
const getInactiveFlag = () =>
  new URLSearchParams(window.location.search).get("reason") === "inactive";

export default function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [departments, setDepartments] = useState<Department[]>([]);
  const [departmentSlug, setDepartmentSlug] = useState("");
  const [departmentsLoading, setDepartmentsLoading] = useState(mode === "register");
  const [departmentsAttempt, setDepartmentsAttempt] = useState(0);
  const [departmentsError, setDepartmentsError] = useState("");
  const [error, setError] = useState("");
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const isInactiveRedirect = useSyncExternalStore(noopSubscribe, getInactiveFlag, () => false);
  const notice =
    mode === "login" && isInactiveRedirect && !noticeDismissed
      ? "You were logged out after 15 minutes of inactivity. Please log in again."
      : "";

  useEffect(() => {
    if (mode !== "register") return;
    let cancelled = false;
    api<{ departments: Department[] }>("/departments")
      .then((res) => {
        if (cancelled) return;
        setDepartments(res.departments);
        setDepartmentSlug((prev) =>
          res.departments.some((d) => d.slug === prev) ? prev : (res.departments[0]?.slug ?? "")
        );
        if (res.departments.length === 0) {
          setDepartmentsError("No departments are available yet. Please try again shortly.");
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDepartmentsError(
            "Could not load departments. The server may be waking up, so try again in a minute."
          );
        }
      })
      .finally(() => {
        if (!cancelled) setDepartmentsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, departmentsAttempt]);

  function retryDepartments() {
    setDepartmentsError("");
    setDepartmentsLoading(true);
    setDepartmentsAttempt((n) => n + 1);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!isLogin && !departmentSlug) {
      setError("Please wait for departments to load before creating your account.");
      return;
    }
    setError("");
    setNoticeDismissed(true);
    setLoading(true);
    try {
      const body =
        mode === "login" ? { email, password } : { name, email, password, departmentSlug };
      const res = await api<{ token: string }>(`/auth/${mode}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setToken(res.token);
      router.push("/chat");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reach the server. It may be waking up, so try again in a minute.");
    } finally {
      setLoading(false);
    }
  }

  async function tryDemo() {
    if (loading || demoLoading) return;
    setError("");
    setNoticeDismissed(true);
    setDemoLoading(true);
    try {
      const res = await api<{ token: string }>("/auth/demo", { method: "POST" });
      setToken(res.token);
      router.push("/chat");
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Could not reach the server. It may be waking up, so try again in a minute."
      );
    } finally {
      setDemoLoading(false);
    }
  }

  const field =
    "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500";
  const isLogin = mode === "login";

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-slate-50 p-4 text-slate-900">
      <div className="w-full max-w-sm">
        <Link href="/" className="mb-4 inline-block text-sm text-slate-500 hover:text-indigo-700">
          ← Back to home
        </Link>
        <form onSubmit={submit} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div>
            <h1 className="text-2xl font-bold text-indigo-700">CampusMind</h1>
            <p className="text-sm text-slate-500">
              {isLogin ? "Welcome back. Log in to continue." : "Create your free account in under a minute."}
            </p>
          </div>

          {!isLogin && (
            <input className={field} placeholder="Full name" value={name} onChange={(e) => setName(e.target.value)} required />
          )}
          <input className={field} type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <input
            className={field}
            type="password"
            placeholder={isLogin ? "Password" : "Password (min 8 characters)"}
            minLength={isLogin ? undefined : 8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          {!isLogin && (
            <div className="space-y-1.5">
              <select
                className={field}
                aria-label="Department"
                value={departmentSlug}
                onChange={(e) => setDepartmentSlug(e.target.value)}
                disabled={departmentsLoading || departments.length === 0}
                required
              >
                {departments.length === 0 ? (
                  <option value="">
                    {departmentsLoading ? "Loading departments..." : "No departments available"}
                  </option>
                ) : (
                  departments.map((d) => (
                    <option key={d.id} value={d.slug}>
                      {d.name}
                    </option>
                  ))
                )}
              </select>
              {departmentsError && (
                <div className="flex items-center justify-between gap-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">
                  <span>{departmentsError}</span>
                  <button
                    type="button"
                    onClick={retryDepartments}
                    className="shrink-0 font-semibold underline hover:text-red-900"
                  >
                    Retry
                  </button>
                </div>
              )}
            </div>
          )}

          {notice && (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">{notice}</p>
          )}
          {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

          <button
            type="submit"
            disabled={loading || demoLoading || (!isLogin && (departmentsLoading || !departmentSlug))}
            className="w-full rounded-md bg-indigo-600 px-3 py-2 font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
          >
            {loading ? "Please wait..." : isLogin ? "Log in" : "Create account"}
          </button>

          {isLogin && (
            <div className="space-y-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={tryDemo}
                disabled={loading || demoLoading}
                className="w-full rounded-md border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-60"
              >
                {demoLoading ? "Opening demo..." : "Try Demo Account"}
              </button>
              <p className="text-center text-xs text-slate-500">
                Instant student access — no sign-up required.
              </p>
            </div>
          )}

          <p className="text-center text-sm text-slate-600">
            {isLogin ? (
              <>
                New here?{" "}
                <Link href="/signup" className="font-medium text-indigo-700 hover:underline">
                  Sign up free
                </Link>
              </>
            ) : (
              <>
                Already have an account?{" "}
                <Link href="/login" className="font-medium text-indigo-700 hover:underline">
                  Log in
                </Link>
              </>
            )}
          </p>
        </form>
      </div>
    </main>
  );
}
