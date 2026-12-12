import { createStreamRequest } from '@/api/ai';
import type { Message, SendMessageRequest } from '@/api/types.ts';
import {
  ErrorCode,
  type AiStreamEvent,
  type ErrorCodeValue,
} from '@lucy/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useHookFetch } from 'hook-fetch/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { conversationListAll, useConversation } from './use-ai';

// Message.thinking 为 string | null，ChatMessage 重新声明为可选 string，故用 Omit 剔除后重定义，避免类型冲突；
// truncated 同理：后端允许 null，归一化为可选 boolean；errorCode/errorMessage 在下面重新声明
// （UI 只消费归一后的 error 文案与可选码）
export interface ChatMessage extends Omit<
  Message,
  'thinking' | 'truncated' | 'errorCode' | 'errorMessage'
> {
  streaming?: boolean;
  error?: string;
  errorCode?: number;
  errorMessage?: string;
  thinking?: string;
  truncated?: boolean;
}

// SSE error 事件码 → 用户文案。后端 AI_GENERATE_FAILED 透传的是原始 err.message，
// 可能含技术细节，故按码统一映射为稳定文案；未知码回退到后端 message。
const SSE_ERROR_TEXT: Partial<Record<ErrorCodeValue, string>> = {
  [ErrorCode.AI_CONVERSATION_NOT_FOUND]: '会话不存在或已被删除',
  [ErrorCode.AI_CONVERSATION_BUSY]: '该会话正在生成中，请稍候',
  [ErrorCode.AI_GENERATE_ABORTED]: '生成中断',
  [ErrorCode.AI_GENERATE_FAILED]: '生成失败，请稍后重试',
  [ErrorCode.AI_GENERATE_TIMEOUT]: '模型响应超时，请稍后重试',
  [ErrorCode.AI_PROVIDER_RATE_LIMITED]: '供应商限流，请稍后重试',
  [ErrorCode.AI_PROVIDER_UNAVAILABLE]: '供应商服务异常',
  [ErrorCode.AI_PROVIDER_NOT_FOUND]:
    '接口或模型不存在，请检查 Base URL 与模型名',
  [ErrorCode.AI_PROVIDER_UNREACHABLE]: '无法连接到 API Base URL',
  [ErrorCode.AI_MODEL_REQUIRED]: '请先配置并选择模型',
  [ErrorCode.AI_MODEL_NOT_FOUND]: '所选模型不可用，请重新选择',
};

const sseErrorText = (code: number, fallback: string): string =>
  SSE_ERROR_TEXT[code as ErrorCodeValue] ?? fallback;

// ai 消息的 failed/aborted 状态映射为错误文案，其余状态返回 undefined（无错误）。
// 历史必须与首轮流式同一句话：落库的 errorCode 走同一张 SSE 映射表，未知码（凭证 /
// Base URL 守卫等动态文案）回退落库 message；本功能上线前的存量行没有两项，保留原兜底。
const getAiStatusText = (m: Message) => {
  if (m.role !== 'ai') return undefined;
  if (m.status !== 'failed' && m.status !== 'aborted') return undefined;
  const fallback = m.status === 'failed' ? '生成失败' : '生成中断';
  if (m.errorCode === null || m.errorCode === undefined) return fallback;
  return sseErrorText(m.errorCode, m.errorMessage ?? fallback);
};

// 服务端消息 → UI 消息：补 error 文案；后端 thinking 允许 null（DB nullable），
// 交互上 null 与 undefined 均视为「无思考」，归一化为 undefined 便于下游 string 消费。
const toChatMessage = (m: Message): ChatMessage => ({
  ...m,
  thinking: m.thinking ?? undefined,
  truncated: m.truncated ?? undefined,
  // 同上：DB nullable → UI 可选
  errorCode: m.errorCode ?? undefined,
  errorMessage: m.errorMessage ?? undefined,
  error: getAiStatusText(m),
});

// 乐观消息的临时 id（服务端历史用真实 id，二者以 id 作为渲染/更新键）
let msgSeq = 0;
const tmpId = (prefix: string) => `${prefix}-${Date.now()}-${msgSeq++}`;

export function useChatStream(conversationId: string | undefined) {
  const conversationQuery = useConversation(conversationId);
  const queryClient = useQueryClient();

  // 服务端历史：只读派生，永不作为流式写入目标
  const historyMessages = useMemo<ChatMessage[]>(
    () => (conversationQuery.data?.messages ?? []).map(toChatMessage),
    [conversationQuery.data],
  );

  // 流式消息：本次会话乐观追加的 user/ai，作为历史之上的尾部覆盖层。
  // 与历史分开存储，服务端快照永远覆盖不到，天然规避「晚到的空历史清空乐观消息」。
  const [live, setLive] = useState<ChatMessage[]>([]);
  // live 所属会话；换会话时据此判断是否需要清空重来
  const liveConvRef = useRef<string | null>(null);

  // 流式态：live 中是否有正在生成的 ai 气泡（换会话自动归零，无需单独重置）
  const streaming = live.some((m) => m.role === 'ai' && m.streaming);

  const { stream, cancel } = useHookFetch({
    request: createStreamRequest,
    onError: () => {},
  });

  // useHookFetch 的 cancel 每次渲染重建（引用不稳定），用 ref 持有，卸载/切会话时安全调用。
  // 同步写入放在 effect：渲染期写 ref 在并发渲染下可能写入未提交的值。
  const cancelRef = useRef(cancel);
  useEffect(() => {
    cancelRef.current = cancel;
  }, [cancel]);

  // 切换会话或卸载：中止在途流；若离开 live 所属会话则清空它
  useEffect(() => {
    if (liveConvRef.current !== conversationId) {
      setLive([]);
      liveConvRef.current = conversationId ?? null;
    }
    return () => cancelRef.current();
  }, [conversationId]);

  // 单一渲染源 = 历史 + 流式覆盖
  const messages = useMemo<ChatMessage[]>(
    () => [...historyMessages, ...live],
    [historyMessages, live],
  );

  // 只替换被更新的那条消息，其余保持引用稳定，便于下游 memo 组件跳过未变气泡的重复渲染
  function updateMessage(id: string, updater: (m: ChatMessage) => ChatMessage) {
    setLive((prev) => {
      let changed = false;
      const next = prev.map((m) => {
        if (m.id !== id) return m;
        const updated = updater(m);
        if (updated === m) return m;
        changed = true;
        return updated;
      });
      return changed ? next : prev;
    });
  }

  // 追加本次会话的乐观 user + ai 占位，返回 ai 临时 id 供流式过程定位
  function appendOptimistic(conversationId: string, text: string) {
    const now = new Date().toISOString();
    const userId = tmpId('user');
    const aiId = tmpId('ai');
    setLive((prev) => [
      ...(liveConvRef.current === conversationId ? prev : []),
      {
        id: userId,
        conversationId,
        role: 'user',
        content: text,
        status: 'complete',
        createdAt: now,
      },
      {
        id: aiId,
        conversationId,
        role: 'ai',
        content: '',
        status: null,
        createdAt: now,
        streaming: true,
      },
    ]);
    liveConvRef.current = conversationId;
    return aiId;
  }

  async function send(
    conversationId: string | undefined,
    content: string,
    options: { reasoning?: boolean; modelProviderId?: string } = {},
  ) {
    if (!conversationId) return;
    const text = content.trim();
    const aiId = appendOptimistic(conversationId, text);
    // 省略未提供的可选项，避免把 undefined 写进请求体
    const payload: SendMessageRequest = { content: text };
    if (options.reasoning !== undefined) payload.reasoning = options.reasoning;
    if (options.modelProviderId !== undefined) {
      payload.modelProviderId = options.modelProviderId;
    }
    try {
      // 逐帧消费事件流：delta 累积内容，done/error 结束流式态
      for await (const chunk of stream(conversationId, payload)) {
        const event = chunk.result as AiStreamEvent | null;
        if (!event) continue;
        if (event.type === 'delta') {
          updateMessage(aiId, (m) => ({
            ...m,
            content: m.content + (event.data.content ?? ''),
            thinking: (m.thinking ?? '') + (event.data.thinking ?? ''),
          }));
        } else if (event.type === 'error') {
          updateMessage(aiId, (m) => ({
            ...m,
            streaming: false,
            error: sseErrorText(event.data.code, event.data.message),
            errorCode: event.data.code,
          }));
        } else if (event.type === 'done') {
          const truncated = event.data.truncated === true;
          updateMessage(aiId, (m) => ({
            ...m,
            streaming: false,
            ...(truncated ? { truncated: true } : {}),
          }));
        }
      }
    } catch {
      // 流抛错（如网络中断）：把 ai 消息标记为中断
      updateMessage(aiId, (m) => ({
        ...m,
        streaming: false,
        error: '生成中断',
      }));
    } finally {
      // 无论成功/失败/中断都收尾：结束流式态，并让左栏会话列表刷新
      // （首条消息后标题会自动生成、排序可能变化）
      updateMessage(aiId, (m) => ({ ...m, streaming: false }));
      await queryClient.invalidateQueries({ queryKey: conversationListAll });
    }
  }

  function stop() {
    cancel();
  }

  return {
    messages,
    streaming,
    isLoading: conversationQuery.isLoading,
    error: conversationQuery.error,
    // 会话默认模型：供聊天页初始化选择，避免组件再单独 useConversation 挂第二个 observer
    modelProviderId: conversationQuery.data?.modelProviderId ?? undefined,
    send,
    stop,
  };
}
