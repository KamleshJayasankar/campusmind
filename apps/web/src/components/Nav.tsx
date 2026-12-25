"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { clearToken, User } from "@/lib/api";

export default function Nav({ user }: { user: User }) {
  const pathname = usePathname();
  const router = useRouter();

  const link = (href: string, label: string) => (
    <Link
      href={href}
      className={`shrink-0 rounded-md px-2.5 py-1.5 text-sm font-medium sm:px-3 ${
        pathname === href ? "bg-indigo-50 text-indigo-700" : "text-slate-600 hover:bg-slate-100"
      }`}
    >
      {label}
    </Link>
  );

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 sm:px-4">
      <div className="flex min-w-0 items-center gap-2 sm:gap-4">
        <Link href="/chat" className="shrink-0 text-base font-bold text-indigo-700 sm:text-lg">
          CampusMind
        </Link>
        <nav className="flex gap-1">
          {link("/chat", "Chat")}
          {link("/documents", "Documents")}
          {user.role === "admin" && link("/analytics", "Analytics")}
        </nav>
      </div>
      <div className="flex min-w-0 shrink-0 items-center gap-2 text-sm text-slate-600 sm:gap-3">
        <span className="hidden max-w-[180px] truncate sm:inline">
          {user.name} <span className="text-slate-400">({user.role})</span>
        </span>
        <button
          onClick={() => {
            clearToken();
            router.replace("/login");
          }}
          className="shrink-0 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 sm:px-3 sm:text-sm"
        >
          Log out
        </button>
      </div>
    </header>
  );
}
