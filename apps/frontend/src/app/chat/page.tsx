"use client";

import { Suspense, useState, useEffect, useRef, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { chatApi } from "@/lib/chat-api";
import type { ChatSession, ChatMessage, ChatModel, ChatContextUsage } from "@/lib/chat-types";
import { readBrowserStorage, writeBrowserStorage } from "@/lib/browser-storage";
import AppHeader from "@/components/AppHeader";
import Sidebar from "./components/Sidebar";
import MessageList from "./components/MessageList";
import MessageInput from "./components/MessageInput";
import TopBar from "./components/TopBar";
import SessionDrawer from "./components/SessionDrawer";

const MODEL_STORAGE_KEY = "lumina_chat_model";

function ChatPageContent() {
  const searchParams = useSearchParams();
  const requestedSessionId = searchParams.get("session");
  const handledSessionParamRef = useRef<string | null>(null);

  // 会话状态
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);

  // 模型状态
  const [models, setModels] = useState<ChatModel[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [loadingModels, setLoadingModels] = useState(true);
  const [modelError, setModelError] = useState(false);
  const [contextUsage, setContextUsage] = useState<ChatContextUsage | null>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextError, setContextError] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const closeSessions = useCallback(() => setSessionsOpen(false), []);

  // 余额
  const [balance, setBalance] = useState<number | null>(null);

  // 发送状态
  const [sending, setSending] = useState(false);
  const tempImageUrlsRef = useRef(new Map<string, string[]>());

  // 错误提示
  const [error, setError] = useState("");

  // AbortController 用于取消流式请求
  const abortRef = useRef<AbortController | null>(null);

  // 防止旧的会话/消息请求在新状态上落地
  const sessionListRequestRef = useRef(0);
  const messageListRequestRef = useRef(0);
  const skipNextSessionLoadRef = useRef<string | null>(null);
  const interactionVersionRef = useRef(0);

  // 初始化：加载会话列表、模型列表、余额
  useEffect(() => {
    loadSessions();
    loadModels();
    loadBalance();
  }, []);

  // 历史记录页通过 ?session=<id> 进入时，只在参数首次出现时定位会话，
  // 之后用户在侧边栏切换会话不会再被旧参数覆盖。
  useEffect(() => {
    if (
      !requestedSessionId ||
      handledSessionParamRef.current === requestedSessionId
    ) {
      return;
    }

    handledSessionParamRef.current = requestedSessionId;
    abortRef.current?.abort();
    setCurrentSessionId(requestedSessionId);
  }, [requestedSessionId]);

  // 切换会话时加载历史消息
  useEffect(() => {
    if (currentSessionId) {
      if (skipNextSessionLoadRef.current === currentSessionId) {
        skipNextSessionLoadRef.current = null;
        messageListRequestRef.current += 1;
        setLoadingMessages(false);
        return;
      }
      loadMessages(currentSessionId);
    } else {
      messageListRequestRef.current += 1;
      setLoadingMessages(false);
      setMessages([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSessionId]);

  useEffect(() => {
    let active = true;
    if (!selectedModel) {
      setContextUsage(null);
      setContextLoading(false);
      setContextError(false);
      return () => { active = false; };
    }

    setContextLoading(true);
    setContextError(false);
    chatApi.getContextUsage(currentSessionId, selectedModel)
      .then((usage) => {
        if (active) setContextUsage(usage);
      })
      .catch(() => {
        if (active) {
          setContextUsage(null);
          setContextError(true);
        }
      })
      .finally(() => {
        if (active) setContextLoading(false);
      });
    return () => { active = false; };
  }, [currentSessionId, selectedModel, messages.length, sending]);

  // 组件卸载时取消进行中的请求
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  async function loadSessions() {
    const requestId = ++sessionListRequestRef.current;
    try {
      const res = await chatApi.getSessions(1, 50);
      if (requestId !== sessionListRequestRef.current) return;
      setSessions(res.sessions);
    } catch {
      if (requestId !== sessionListRequestRef.current) return;
      setError("加载会话列表失败");
    }
  }

  async function loadModels() {
    setLoadingModels(true);
    setModelError(false);
    try {
      const list = await chatApi.getChatModels();
      setModels(list);
      // 从 localStorage 恢复上次选择的模型
      const saved = readBrowserStorage(MODEL_STORAGE_KEY);
      if (saved && list.some((m) => m.name === saved)) {
        setSelectedModel(saved);
      } else if (list.length > 0) {
        setSelectedModel(list[0].name);
      }
    } catch {
      setModelError(true);
    } finally {
      setLoadingModels(false);
    }
  }

  async function loadBalance() {
    try {
      const res = await chatApi.getBalance();
      setBalance(res.balance);
    } catch {
      // 静默失败
    }
  }

  async function loadMessages(sessionId: string) {
    const requestId = ++messageListRequestRef.current;
    setLoadingMessages(true);
    setError("");
    try {
      const res = await chatApi.getMessages(sessionId, 1, 50);
      if (requestId !== messageListRequestRef.current) return;
      setMessages(res.messages);
    } catch {
      if (requestId !== messageListRequestRef.current) return;
      setError("加载历史消息失败");
    } finally {
      if (requestId === messageListRequestRef.current) {
        setLoadingMessages(false);
      }
    }
  }

  // 创建新会话
  async function handleNewSession() {
    if (compacting) return;
    setSessionsOpen(false);
    // 中止当前流式请求
    abortRef.current?.abort();
    interactionVersionRef.current += 1;
    messageListRequestRef.current += 1;
    skipNextSessionLoadRef.current = null;
    setCurrentSessionId(null);
    setMessages([]);
    setLoadingMessages(false);
    setError("");
  }

  // 切换会话
  function handleSelectSession(sessionId: string) {
    if (compacting) return;
    setSessionsOpen(false);
    if (sessionId === currentSessionId) return;
    abortRef.current?.abort();
    interactionVersionRef.current += 1;
    setCurrentSessionId(sessionId);
  }

  // 删除会话
  async function handleDeleteSession(sessionId: string) {
    if (compacting) return;
    try {
      await chatApi.deleteSession(sessionId);
      sessionListRequestRef.current += 1;
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      if (sessionId === currentSessionId) {
        interactionVersionRef.current += 1;
        messageListRequestRef.current += 1;
        setCurrentSessionId(null);
        setMessages([]);
        setLoadingMessages(false);
      }
    } catch {
      setError("删除会话失败");
    }
  }

  // 切换模型
  function handleModelChange(modelName: string) {
    if (compacting) return;
    setSelectedModel(modelName);
    setContextUsage(null);
    setContextError(false);
    writeBrowserStorage(MODEL_STORAGE_KEY, modelName);
  }

  async function handleCompactContext() {
    if (!currentSessionId || !selectedModel || compacting) return;
    setCompacting(true);
    setError("");
    try {
      const result = await chatApi.compactContext(currentSessionId, selectedModel);
      setContextUsage(result.contextUsage);
      setContextError(false);
    } catch (compactError) {
      setError(compactError instanceof Error ? compactError.message : "压缩上下文失败");
    } finally {
      setCompacting(false);
    }
  }

  // 发送消息
  const handleSend = useCallback(
    async (content: string, images: File[] = []) => {
      if ((!content.trim() && images.length === 0) || sending) return;

      const interactionVersion = interactionVersionRef.current;

      if (!selectedModel) {
        setError("请先选择模型");
        return;
      }

      setError("");
      setSending(true);

      // 如果没有当前会话，先创建一个
      let sessionId = currentSessionId;
      if (!sessionId) {
        try {
          const session = await chatApi.createSession();
          if (interactionVersion !== interactionVersionRef.current) {
            setSending(false);
            return;
          }
          sessionId = session.id;
          // 懒创建的新会话暂时没有历史消息，跳过这一次空历史加载，
          // 避免覆盖下面即将写入的乐观消息。
          skipNextSessionLoadRef.current = sessionId;
          sessionListRequestRef.current += 1;
          setCurrentSessionId(sessionId);
          setSessions((prev) => [session, ...prev]);
        } catch {
          setError("创建会话失败");
          setSending(false);
          return;
        }
      }

      // 乐观更新：立即显示用户消息
      const tempUserMsg: ChatMessage = {
        id: `temp-${Date.now()}`,
        role: "USER",
        content,
        tokens: null,
        cost: null,
        createdAt: new Date().toISOString(),
        attachments: images.map((file, index) => ({
          id: `temp-attachment-${index}`,
          mimeType: file.type,
          size: file.size,
          url: URL.createObjectURL(file),
        })),
      };
      tempImageUrlsRef.current.set(tempUserMsg.id, (tempUserMsg.attachments ?? []).map((attachment) => attachment.url));

      // 空的 AI 消息占位（流式填充）
      const tempAiMsg: ChatMessage = {
        id: `temp-ai-${Date.now()}`,
        role: "ASSISTANT",
        content: "",
        tokens: null,
        cost: null,
        createdAt: new Date().toISOString(),
      };

      // 发送时使当前历史加载失效，避免其返回结果覆盖乐观消息。
      messageListRequestRef.current += 1;
      setLoadingMessages(false);
      setMessages((prev) => [...prev, tempUserMsg, tempAiMsg]);

      // 创建 AbortController
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const stream = chatApi.sendMessageStream(
          sessionId,
          content,
          selectedModel,
          { signal: controller.signal, images },
        );

        let aiContent = "";

        for await (const event of stream) {
          if (controller.signal.aborted) break;

          switch (event.type) {
            case "accepted": {
              tempImageUrlsRef.current.get(tempUserMsg.id)?.forEach(URL.revokeObjectURL);
              tempImageUrlsRef.current.delete(tempUserMsg.id);
              setMessages((prev) => prev.map((message) =>
                message.id === tempUserMsg.id ? { ...message, attachments: event.attachments } : message,
              ));
              break;
            }
            case "content":
              aiContent += event.content;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === tempAiMsg.id ? { ...m, content: aiContent } : m,
                ),
              );
              break;

            case "done":
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === tempAiMsg.id
                    ? {
                        ...m,
                        content: aiContent,
                        tokens: event.usage.totalTokens,
                        inputTokens: event.usage.inputTokens,
                        outputTokens: event.usage.outputTokens,
                        usageEstimated: event.usageEstimated,
                        cost: event.cost,
                      }
                    : m,
                ),
              );
              // 刷新余额
              loadBalance();
              break;

            case "error":
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === tempAiMsg.id
                    ? { ...m, content: `[错误] ${event.message}` }
                    : m,
                ),
              );
              setError(event.message);
              break;
          }
        }

        // 刷新会话列表（标题可能被自动更新了）
        if (!controller.signal.aborted) {
          loadSessions();
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : "发送失败";
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempAiMsg.id ? { ...m, content: m.content ? `${m.content}\n\n[错误] ${msg}` : `[错误] ${msg}` } : m,
          ),
        );
        setError(msg);
        // The server may have completed and charged after the connection dropped.
        void loadBalance();
        void loadSessions();
      } finally {
        setSending(false);
        abortRef.current = null;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentSessionId, selectedModel, sending],
  );

  return (
    <main className="grid h-dvh min-h-[480px] grid-cols-1 grid-rows-[auto_minmax(0,1fr)] bg-[#f7f7f5] text-gray-900">
      <AppHeader title="AI 聊天" active="chat" />

      <div className="mx-auto grid w-full min-w-0 max-w-6xl grid-rows-[minmax(0,1fr)] gap-4 px-2 py-2 sm:px-6 sm:py-3 lg:grid-cols-[240px_minmax(0,1fr)]">
        <div className="hidden min-h-0 lg:block">
          <Sidebar
            sessions={sessions}
            currentSessionId={currentSessionId}
            onNewSession={handleNewSession}
            onSelectSession={handleSelectSession}
            onDeleteSession={handleDeleteSession}
          />
        </div>

        <section className="flex min-h-0 min-w-0 flex-col rounded-2xl border border-gray-200 bg-white shadow-sm">
          <TopBar
            models={models}
            selectedModel={selectedModel}
            onModelChange={handleModelChange}
            balance={balance}
            loadingModels={loadingModels}
            modelError={modelError}
            onRetryModels={loadModels}
            onOpenSessions={() => setSessionsOpen(true)}
            contextUsage={contextUsage}
            contextLoading={contextLoading}
            contextError={contextError}
            compacting={compacting}
            canCompact={Boolean(currentSessionId && contextUsage?.canCompact && !sending)}
            onCompact={() => void handleCompactContext()}
          />

          {error && (
            <div className="mx-5 mt-4 shrink-0 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700" role="alert">
              {error}
            </div>
          )}

          <MessageList messages={messages} loading={loadingMessages} />

          <MessageInput
            onSend={handleSend}
            disabled={sending || compacting || !selectedModel}
            sending={sending || compacting}
            allowImages={models.find((model) => model.name === selectedModel)?.supportsVision ?? false}
            placeholder={
              compacting
                ? "正在压缩上下文…"
                : !selectedModel
                ? "请先选择模型"
                : "输入消息，聊聊你的想法…"
            }
          />
        </section>
      </div>
      <SessionDrawer open={sessionsOpen} onClose={closeSessions}>
        <Sidebar sessions={sessions} currentSessionId={currentSessionId} onNewSession={handleNewSession} onSelectSession={handleSelectSession} onDeleteSession={handleDeleteSession} />
      </SessionDrawer>
    </main>
  );
}

export default function ChatPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#f7f7f5] text-sm text-gray-400">
          正在加载聊天…
        </div>
      }
    >
      <ChatPageContent />
    </Suspense>
  );
}
