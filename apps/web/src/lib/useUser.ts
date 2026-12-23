"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, clearToken, getToken, UNAUTHORIZED_EVENT, User } from "./api";

export function useUser() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => {
    setError("");
    setAttempt((a) => a + 1);
  }, []);

  useEffect(() => {
    const onUnauthorized = () => {
      clearToken();
      router.replace("/login");
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [router]);

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }

    let cancelled = false;
    api<{ user: User }>("/auth/me")
      .then((res) => {
        if (!cancelled) setUser(res.user);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
          clearToken();
          router.replace("/login");
          return;
        }
        setError("Could not reach the server. It may be waking up, so try again in a minute.");
      });

    return () => {
      cancelled = true;
    };
  }, [router, attempt]);

  return { user, error, retry };
}
