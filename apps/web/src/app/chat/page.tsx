"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, ChatSummary, Message, Source, streamChat } from "@/lib/api";
import { useUser } from "@/lib/useUser";
import Nav from "@/components/Nav";

const EXAMPLES = [
  "How much attendance do I need to write the exam?",
  "What is the last date to pay the exam fee?",
  "What are the placement eligibility rules?",
];

function SourceList({ sources }: { sources: Source[] }) {
  if (sources.length === 0) return null;
  return (
    <div className="mt-3 space-y-1.5 border-t border-slate-100 pt-3">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-400">Sources</p>
      {sources.map((s) => (
        <details key={s.index} className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
          <summary className="cursor-pointer text-slate-700">
            <span className="font-semibold text-indigo-700">[{s.index}]</span> {s.title}
            {s.page ? ` · page ${s.page}` : ""}
            <span className="text-slate-400"> · {Math.round(s.score * 100)}% match</span>
          </summary>
          <p className="mt-2 text-slate-600">{s.snippet}...</p>
        </details>
      ))}
    </div>
  );
}

export default function ChatPage() {
  const { user, error: authError, retry: retryAuth } = useUser();
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chatsError, setChatsError] = useState("");
  const [chatsAttempt, setChatsAttempt] = useState(0);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [statusLabel, setStatusLabel] = useState("Searching documents...");
  const [chatLoading, setChatLoading] = useState(false);
  const [feedbackPendingId, setFeedbackPendingId] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [error, setError] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);
  const tempIdRef = useRef(0);
  const viewVersionRef = useRef(0);
  const streamAbortRef = useRef<AbortController | null>(null);

  const loadChats = useCallback(async () => {
    const res = await api<{ chats: ChatSummary[] }>("/chat");
    setChats(res.chats);
    setChatsError("");
  }, []);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    api<{ chats: ChatSummary[] }>("/chat")
      .then((res) => {
        if (!cancelled) {
          setChats(res.chats);
          setChatsError("");
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) return;
        setChatsError("Could not load chat history.");
      });
    return () => {
      cancelled = true;
    };
  }, [user, chatsAttempt]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileMenuOpen]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
    };
  }, []);

  async function openChat(id: string) {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    const version = ++viewVersionRef.current;
    setMobileMenuOpen(false);
    setError("");
    setLoading(false);
    setChatLoading(true);
    try {
      const res = await api<{ messages: Message[] }>(`/chat/${id}`);
      if (version !== viewVersionRef.current) return;
      setActiveId(id);
      setMessages(res.messages);
    } catch (err) {
      if (version !== viewVersionRef.current) return;
      if (err instanceof ApiError && err.status === 401) return;
      setError("Could not open that chat.");
    } finally {
      if (version === viewVersionRef.current) setChatLoading(false);
    }
  }

  function newChat() {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    viewVersionRef.current += 1;
    setMobileMenuOpen(false);
    setActiveId(null);
    setMessages([]);
    setLoading(false);
    setChatLoading(false);
    setError("");
  }

  async function ask(text: string) {
    const question = text.trim();
    if (!question || loading || chatLoading) return;
    if (question.length < 3) {
      setError("Please enter at least 3 characters.");
      return;
    }
    const version = ++viewVersionRef.current;
    const chatId = activeId ?? undefined;
    tempIdRef.current += 1;
    const tempId = `tmp-${tempIdRef.current}`;
    const tempAssistantId = `tmp-ans-${tempIdRef.current}`;
    const controller = new AbortController();
    streamAbortRef.current?.abort();
    streamAbortRef.current = controller;

    setInput("");
    setError("");
    setStatusLabel("Searching documents...");
    setMessages((m) => [...m, { id: tempId, role: "user", content: question, sources: [] }]);
    setLoading(true);
    let hasAssistantBubble = false;
    try {
      await streamChat(
        { question, chatId },
        {
          onStatus(stage) {
            if (version !== viewVersionRef.current) return;
            setStatusLabel(stage === "generating" ? "Writing answer..." : "Searching documents...");
          },
          onToken(delta) {
            if (version !== viewVersionRef.current) return;
            if (!hasAssistantBubble) {
              hasAssistantBubble = true;
              setMessages((m) => [
                ...m,
                { id: tempAssistantId, role: "assistant", content: delta, sources: [], feedback: null },
              ]);
            } else {
              setMessages((m) =>
                m.map((msg) =>
                  msg.id === tempAssistantId ? { ...msg, content: msg.content + delta } : msg
                )
              );
            }
          },
          onDone(res) {
            loadChats().catch(() => {});
            if (version !== viewVersionRef.current) return;
            setActiveId(res.chatId);
            setMessages((m) => {
              const finalMsg: Message = {
                id: res.messageId,
                role: "assistant",
                content: res.answer,
                sources: res.sources,
                feedback: null,
              };
              if (hasAssistantBubble) {
                return m.map((msg) => (msg.id === tempAssistantId ? finalMsg : msg));
              }
              return [...m, finalMsg];
            });
          },
        },
        controller.signal
      );
    } catch (err) {
      if (version !== viewVersionRef.current) return;
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (err instanceof ApiError && err.status === 401) return;
      setMessages((m) => m.filter((msg) => msg.id !== tempId && msg.id !== tempAssistantId));
      setInput((prev) => prev || question);
      setError(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
    } finally {
      if (streamAbortRef.current === controller) streamAbortRef.current = null;
      if (version === viewVersionRef.current) setLoading(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    ask(input);
  }

  async function submitFeedback(messageId: string, value: 1 | -1) {
    if (!activeId || feedbackPendingId === messageId) return;
    const chatId = activeId;
    const version = viewVersionRef.current;
    const current = messages.find((m) => m.id === messageId)?.feedback ?? null;
    const next: 1 | -1 | null = current === value ? null : value;
    setFeedbackPendingId(messageId);
    setError("");
    setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, feedback: next } : m)));
    try {
      await api(`/chat/${chatId}/messages/${messageId}/feedback`, {
        method: "PATCH",
        body: JSON.stringify({ feedback: next }),
      });
    } catch (err) {
      if (version !== viewVersionRef.current) return;
      setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, feedback: current } : m)));
      if (err instanceof ApiError && err.status === 401) return;
      setError("Could not save feedback. Please try again.");
    } finally {
      setFeedbackPendingId(null);
    }
  }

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

  const chatList = (
    <>
      <div className="p-3">
        <button
          onClick={newChat}
          className="w-full rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700"
        >
          + New chat
        </button>
      </div>
      <div className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
        {chatsError && (
          <div className="mx-1 mb-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">
            <p>{chatsError}</p>
            <button
              type="button"
              onClick={() => {
                setChatsError("");
                setChatsAttempt((n) => n + 1);
              }}
              className="mt-1 font-semibold underline hover:text-red-900"
            >
              Retry
            </button>
          </div>
        )}
        {chats.map((c) => (
          <button
            key={c.id}
            onClick={() => openChat(c.id)}
            className={`w-full truncate rounded-md px-3 py-2 text-left text-sm ${
              c.id === activeId ? "bg-indigo-50 text-indigo-700" : "text-slate-700 hover:bg-slate-100"
            }`}
          >
            {c.title ?? "Untitled chat"}
          </button>
        ))}
      </div>
    </>
  );

  return (
    <div className="flex h-dvh flex-col bg-slate-50 text-slate-900">
      <Nav user={user} />
      <div className="flex items-center justify-between border-b border-slate-200 bg-white px-3 py-2 md:hidden">
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
        >
          Chats ({chats.length})
        </button>
        <button
          type="button"
          onClick={newChat}
          className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
        >
          + New chat
        </button>
      </div>

      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden" role="dialog" aria-modal="true" aria-label="Chat history">
          <aside className="flex w-72 max-w-[80vw] flex-col bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2">
              <span className="text-sm font-semibold text-slate-800">Chat history</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
              >
                Close
              </button>
            </div>
            {chatList}
          </aside>
          <button
            type="button"
            aria-label="Close chat history"
            className="flex-1 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white md:flex">
          {chatList}
        </aside>

        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex-1 overflow-y-auto p-4">
            <div className="mx-auto max-w-3xl space-y-4">
              {chatLoading ? (
                <div className="py-16 text-center text-sm text-slate-500">Loading chat...</div>
              ) : (
                <>
                  {messages.length === 0 && !loading && (
                    <div className="py-16 text-center">
                      <h2 className="text-xl font-semibold">Ask about your college documents</h2>
                      <p className="mt-1 text-sm text-slate-500">Answers come only from uploaded documents, with sources.</p>
                      <div className="mt-6 flex flex-col items-center gap-2">
                        {EXAMPLES.map((q) => (
                          <button
                            key={q}
                            onClick={() => ask(q)}
                            className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm text-slate-700 hover:bg-slate-100"
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {messages.map((m) =>
                    m.role === "user" ? (
                      <div key={m.id} className="flex justify-end">
                        <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-2 text-white">
                          {m.content}
                        </div>
                      </div>
                    ) : (
                      <div key={m.id} className="flex justify-start">
                        <div className="max-w-[85%] rounded-2xl rounded-bl-sm border border-slate-200 bg-white px-4 py-3 shadow-sm">
                          <p className="whitespace-pre-wrap">{m.content}</p>
                          <SourceList sources={m.sources} />
                          {!m.id.startsWith("tmp-") && (
                            <div className="mt-2 flex items-center gap-1.5 border-t border-slate-100 pt-2">
                              <span className="mr-1 text-xs text-slate-400">Was this helpful?</span>
                              <button
                                type="button"
                                aria-label="Mark answer helpful"
                                aria-pressed={m.feedback === 1}
                                disabled={feedbackPendingId === m.id}
                                onClick={() => submitFeedback(m.id, 1)}
                                className={`rounded-md border px-2 py-0.5 text-xs font-medium transition disabled:opacity-50 ${
                                  m.feedback === 1
                                    ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                                    : "border-slate-200 bg-white text-slate-500 hover:bg-slate-50 hover:text-slate-700"
                                }`}
                              >
                                Helpful
                              </button>
                              <button
                                type="button"
                                aria-label="Mark answer not helpful"
                                aria-pressed={m.feedback === -1}
                                disabled={feedbackPendingId === m.id}
                                onClick={() => submitFeedback(m.id, -1)}
                                className={`rounded-md border px-2 py-0.5 text-xs font-medium transition disabled:opacity-50 ${
                                  m.feedback === -1
                                    ? "border-red-300 bg-red-50 text-red-700"
                                    : "border-slate-200 bg-white text-slate-500 hover:bg-slate-50 hover:text-slate-700"
                                }`}
                              >
                                Not helpful
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  )}

                  {loading && !messages.some((m) => m.id.startsWith("tmp-ans-")) && (
                    <div className="flex justify-start">
                      <div className="rounded-2xl rounded-bl-sm border border-slate-200 bg-white px-4 py-3 text-slate-500">
                        {statusLabel}
                      </div>
                    </div>
                  )}
                </>
              )}
              {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
              <div ref={bottomRef} />
            </div>
          </div>

          <form onSubmit={onSubmit} className="border-t border-slate-200 bg-white p-3">
            <div className="mx-auto flex max-w-3xl gap-2">
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask a question..."
                maxLength={1000}
                className="flex-1 rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
              />
              <button
                type="submit"
                disabled={loading || chatLoading || input.trim().length < 3}
                className="rounded-md bg-indigo-600 px-4 py-2 font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                Send
              </button>
            </div>
          </form>
        </main>
      </div>
    </div>
  );
}
