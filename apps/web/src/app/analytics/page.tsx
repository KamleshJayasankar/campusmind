"use client";

import { useEffect, useState } from "react";
import { api, AnalyticsResponse, ApiError } from "@/lib/api";
import { useUser } from "@/lib/useUser";
import Nav from "@/components/Nav";

function StatCard({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-bold text-slate-900">{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

export default function AnalyticsPage() {
  const { user, error: authError, retry: retryAuth } = useUser();
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user || user.role !== "admin") return;
    let cancelled = false;
    api<AnalyticsResponse>("/analytics")
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setError("");
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) return;
        setError(err instanceof ApiError ? err.message : "Could not load analytics.");
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  const loading = user?.role === "admin" && !data && !error;

  if (!user) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 p-4 text-center text-slate-500">
        {authError ? (
          <>
            <p className="max-w-sm rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">{authError}</p>
            <button
              onClick={retryAuth}
              className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
            >
              Try again
            </button>
          </>
        ) : (
          "Loading..."
        )}
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900">
      <Nav user={user} />
      <main className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
        <div>
          <h1 className="text-2xl font-bold">Analytics</h1>
          <p className="mt-1 text-sm text-slate-500">
            Track document coverage, unanswered questions, and answer quality across CampusMind.
          </p>
        </div>

        {user.role !== "admin" ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            Analytics are available only to administrators.
          </div>
        ) : loading ? (
          <div className="py-12 text-center text-sm text-slate-500">Loading analytics...</div>
        ) : error ? (
          <div className="rounded-md bg-red-50 p-4 text-sm text-red-700">{error}</div>
        ) : data ? (
          <>
            <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <StatCard label="Users" value={data.overview.totalUsers} />
              <StatCard
                label="Documents"
                value={data.overview.totalDocuments}
                hint={`${data.overview.readyDocuments} ready · ${data.overview.failedDocuments} failed`}
              />
              <StatCard
                label="Questions answered"
                value={data.overview.totalQuestions}
                hint={`${data.overview.totalChats} chats`}
              />
              <StatCard
                label="Refusal rate"
                value={`${Math.round(data.overview.refusalRate * 100)}%`}
                hint={`${data.overview.refusedAnswers} unanswered`}
              />
            </section>

            <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <StatCard
                label="Helpful ratings"
                value={data.overview.feedbackHelpful}
                hint="Assistant answers marked Helpful"
              />
              <StatCard
                label="Not helpful ratings"
                value={data.overview.feedbackNotHelpful}
                hint="Assistant answers marked Not helpful"
              />
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <h2 className="text-base font-semibold">Documents by department</h2>
              {data.documentsByDepartment.length === 0 ? (
                <p className="mt-2 text-sm text-slate-500">No departments found.</p>
              ) : (
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                      <tr>
                        <th className="py-2 pr-4">Department</th>
                        <th className="py-2 pr-4">Total</th>
                        <th className="py-2 pr-4">Ready</th>
                        <th className="py-2">Failed</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.documentsByDepartment.map((dept) => (
                        <tr key={dept.slug}>
                          <td className="py-2 pr-4 font-medium text-slate-800">{dept.name}</td>
                          <td className="py-2 pr-4">{dept.count}</td>
                          <td className="py-2 pr-4 text-emerald-700">{dept.readyCount}</td>
                          <td className="py-2 text-red-700">{dept.failedCount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <h2 className="text-base font-semibold">Recent unanswered questions</h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Questions where CampusMind refused — good candidates for new documents.
                </p>
                {data.recentUnanswered.length === 0 ? (
                  <p className="mt-3 text-sm text-slate-500">No unanswered questions yet.</p>
                ) : (
                  <ul className="mt-3 divide-y divide-slate-100 text-sm">
                    {data.recentUnanswered.map((item) => (
                      <li key={item.id} className="py-2.5">
                        <p className="text-slate-800">{item.question}</p>
                        <p className="mt-0.5 text-xs text-slate-400">
                          {item.department_name ?? "No department"} ·{" "}
                          {new Date(item.created_at).toLocaleDateString()}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <h2 className="text-base font-semibold">Recent not-helpful answers</h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Answers rated Not helpful by users.
                </p>
                {data.recentNegativeFeedback.length === 0 ? (
                  <p className="mt-3 text-sm text-slate-500">No negative feedback yet.</p>
                ) : (
                  <ul className="mt-3 divide-y divide-slate-100 text-sm">
                    {data.recentNegativeFeedback.map((item) => (
                      <li key={item.id} className="py-2.5">
                        <p className="font-medium text-slate-800">{item.question}</p>
                        <p className="mt-1 text-xs text-slate-600">{item.answer_snippet}</p>
                        <p className="mt-0.5 text-xs text-slate-400">
                          {item.department_name ?? "No department"} ·{" "}
                          {new Date(item.created_at).toLocaleDateString()}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          </>
        ) : null}
      </main>
    </div>
  );
}
