'use client';

import { useEffect, useRef, useState } from 'react';
import type { ChatContextUsage, ChatModel } from '@/lib/chat-types';
import { formatChatModelPricing, formatPhoton } from '@/lib/model-pricing';
import UiIcon from '@/components/UiIcon';

interface TopBarProps {
  models: ChatModel[];
  selectedModel: string;
  onModelChange: (model: string) => void;
  balance: number | null;
  loadingModels: boolean;
  modelError: boolean;
  onRetryModels: () => void;
  onOpenSessions: () => void;
  contextUsage: ChatContextUsage | null;
  contextLoading: boolean;
  contextError: boolean;
  compacting: boolean;
  canCompact: boolean;
  onCompact: () => void;
}

export default function TopBar({
  models, selectedModel, onModelChange, balance, loadingModels, modelError,
  onRetryModels, onOpenSessions, contextUsage, contextLoading, contextError,
  compacting, canCompact, onCompact,
}: TopBarProps) {
  const model = models.find((item) => item.name === selectedModel);
  const usage = contextLoading || contextError ? null : contextUsage;
  const percent = usage?.utilizationPercent ?? 0;
  const color = !usage ? 'text-gray-400' : percent >= 90 ? 'text-red-600'
    : percent >= 70 ? 'text-amber-600' : 'text-blue-600';
  const value = compacting ? '压缩中…' : contextError ? '不可用' : usage ? `${percent}%` : '计算中…';
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  return (
    <div className="shrink-0 rounded-t-2xl border-b border-gray-100 bg-white px-3 py-2 sm:px-5">
      <div className="flex items-center gap-2">
        <button type="button" onClick={onOpenSessions} disabled={compacting} aria-label="对话记录" title="对话记录"
          className="ui-icon-button shrink-0 lg:hidden">
          <UiIcon name="sessions" />
        </button>
        <label htmlFor="chat-model" className="sr-only">对话模型</label>
        <select
          id="chat-model"
          value={selectedModel}
          onChange={(event) => onModelChange(event.target.value)}
          disabled={loadingModels || !models.length || compacting}
          aria-describedby={model ? 'chat-model-pricing' : undefined}
          className="h-10 min-w-0 max-w-xs truncate rounded-lg border border-gray-200 bg-white px-2 text-sm font-medium text-gray-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:text-gray-500"
        >
          {!models.length ? (
            <option value="">{loadingModels ? '正在加载模型…' : modelError ? '模型加载失败' : '暂无可用模型'}</option>
          ) : models.map((item) => (
            <option key={item.id} value={item.name}>{item.displayName}{item.supportsVision ? ' · 支持图片' : ''}</option>
          ))}
        </select>
        {modelError && <button type="button" onClick={onRetryModels} className="ui-button-secondary shrink-0">重新加载</button>}
        {model && (
          <div ref={container} className="relative ml-auto shrink-0"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
            }}
            onKeyDown={(event) => {
              if (open && event.key === 'Escape') {
                setOpen(false);
                trigger.current?.focus();
              }
            }}
          >
            <button type="button" ref={trigger} onClick={() => setOpen(!open)}
              aria-expanded={open} aria-controls={open ? 'chat-context' : undefined}
              aria-label={`上下文用量估算：${value}`} title="上下文用量与压缩"
              className="flex h-10 items-center gap-1.5 rounded-lg px-2 text-xs font-medium tabular-nums text-gray-700 hover:bg-gray-50 aria-expanded:bg-blue-50">
              <svg aria-hidden="true" viewBox="0 0 24 24" className={`h-5 w-5 -rotate-90 ${color}`} fill="none" strokeWidth="3">
                <circle cx="12" cy="12" r="9" stroke="currentColor" className="text-gray-200" />
                <circle cx="12" cy="12" r="9" stroke="currentColor" pathLength="100" strokeDasharray={`${percent} 100`} />
              </svg>
              <span className="hidden sm:inline">上下文</span>
              {value}
            </button>
            {open && (
              <div id="chat-context" role="group" aria-label="上下文详情" tabIndex={-1}
                className="absolute right-0 z-30 mt-1 max-h-[55dvh] w-80 max-w-[calc(100vw-3rem)] overflow-y-auto rounded-xl border border-gray-200 bg-white p-4 text-xs leading-5 text-gray-600 shadow-lg">
                <p className="font-semibold text-gray-900">输入用量估算</p>
                {usage ? (
                  <>
                    <p className="my-1 text-sm tabular-nums text-gray-900">
                      {usage.estimatedInputTokens.toLocaleString()} / {usage.inputBudgetTokens.toLocaleString()} Token
                    </p>
                    <p>模型窗口 {usage.contextWindowTokens.toLocaleString()} Token · 预留输出 {usage.reservedOutputTokens.toLocaleString()} Token</p>
                    {usage.omittedMessageCount > 0 && <p>本轮未带入 {usage.omittedMessageCount} 条较早消息</p>}
                    {usage.compactedMessageCount > 0 && <p>已压缩 {usage.compactedMessageCount} 条消息</p>}
                    {usage.hasSummary && <p>已包含压缩摘要</p>}
                  </>
                ) : <p role="status">{contextError ? '暂时无法读取用量' : '正在计算…'}</p>}
                <p className="mt-3 border-t border-gray-100 pt-2">压缩会调用当前模型，按 Token 计费。</p>
                <button type="button" onClick={onCompact} disabled={!usage || !canCompact || compacting}
                  className="mt-2 w-full rounded-lg bg-blue-50 py-2 font-medium text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50">
                  {compacting ? '压缩中…' : '压缩上下文'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="mt-1 flex items-baseline justify-between gap-2 text-xs leading-5 text-gray-500">
        {model && <p id="chat-model-pricing">{formatChatModelPricing(model.pricing)}</p>}
        {balance !== null && (
          <span className={`ml-auto shrink-0 tabular-nums ${balance < 1 ? 'text-red-600' : 'text-gray-700'}`}>
            余额 {formatPhoton(balance, 2)}
          </span>
        )}
      </div>
      {usage && !usage.fits && <p className="text-xs text-red-600" role="status">最新一轮超过输入预算，请缩短内容后重试。</p>}
    </div>
  );
}
