"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  api,
  ApiError,
  clearToken,
  getToken,
  isSessionIdleExpired,
  recordActivity,
  UNAUTHORIZED_EVENT,
  User,
} from "./api";

const ACTIVITY_WRITE_THROTTLE_MS = 10_000;
const IDLE_CHECK_INTERVAL_MS = 15_000;

export function useUser() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const lastWriteRef = useRef(0);

  const retry = useCallback(() => {
    setError("");
    setAttempt((a) => a + 1);
  }, []);

  const logoutInactive = useCallback(() => {
    clearToken();
    router.replace("/login?reason=inactive");
  }, [router]);

  useEffect(() => {
    const onUnauthorized = (event: Event) => {
      const reason = (event as CustomEvent<{ reason?: string }>).detail?.reason;
      clearToken();
      router.replace(reason === "inactive" ? "/login?reason=inactive" : "/login");
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [router]);

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    if (isSessionIdleExpired()) {
      logoutInactive();
      return;
    }
    // Initial check ensures lastActivityAt is initialized for legacy tokens.
    recordActivity();
    lastWriteRef.current = Date.now();

    const checkIdle = () => {
      if (!getToken()) {
        router.replace("/login");
        return;
      }
      if (isSessionIdleExpired()) {
        logoutInactive();
      }
    };

    const onActivity = () => {
      const now = Date.now();
      if (isSessionIdleExpired(now)) {
        logoutInactive();
        return;
      }
      if (now - lastWriteRef.current >= ACTIVITY_WRITE_THROTTLE_MS) {
        recordActivity(now);
        lastWriteRef.current = now;
      }
    };

    const onVisibilityOrFocus = () => {
      if (document.visibilityState === "hidden") return;
      checkIdle();
    };

    const onStorage = (e: StorageEvent) => {
      if (e.key === "token" && !e.newValue) {
        router.replace("/login");
      }
    };

    const events: (keyof WindowEventMap)[] = [
      "mousedown",
      "keydown",
      "scroll",
      "touchstart",
      "pointerdown",
    ];
    for (const eventName of events) {
      window.addEventListener(eventName, onActivity, { passive: true });
    }
    document.addEventListener("visibilitychange", onVisibilityOrFocus);
    window.addEventListener("focus", onVisibilityOrFocus);
    window.addEventListener("storage", onStorage);
    const timer = window.setInterval(checkIdle, IDLE_CHECK_INTERVAL_MS);

    return () => {
      for (const eventName of events) {
        window.removeEventListener(eventName, onActivity);
      }
      document.removeEventListener("visibilitychange", onVisibilityOrFocus);
      window.removeEventListener("focus", onVisibilityOrFocus);
      window.removeEventListener("storage", onStorage);
      window.clearInterval(timer);
    };
  }, [router, logoutInactive]);

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    if (isSessionIdleExpired()) {
      logoutInactive();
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
          router.replace(
            err.message.toLowerCase().includes("inactivity") ? "/login?reason=inactive" : "/login"
          );
          return;
        }
        setError("Could not reach the server. It may be waking up, so try again in a minute.");
      });

    return () => {
      cancelled = true;
    };
  }, [router, attempt, logoutInactive]);

  return { user, error, retry };
}
