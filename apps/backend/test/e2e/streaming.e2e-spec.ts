import { Conversation } from '@/ai/entities/conversation.entity.js';
import { Message } from '@/ai/entities/message.entity.js';
import { BaseUrlPrivateAddressError } from '@/common/base-url-blocked.error.js';
import { ModelProvider } from '@/model-provider/entities/model-provider.entity.js';
import { ModelClientFactory } from '@/model-provider/model-client.factory.js';
import { User } from '@/users/user.entity.js';
import { ErrorCode } from '@lucy/shared';
import { INestApplication } from '@nestjs/common';
import {
  type ApiBody,
  createE2eApp,
  registerAndLogin,
} from '@test/support/e2e-auth.helper.js';
import { randomUUID } from 'node:crypto';
import {
  type IncomingHttpHeaders,
  type Server,
  request as httpRequest,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { DataSource, In } from 'typeorm';

/**
 * 流式对话（`POST /v1/ai/conversations/:id/messages`）的真实 HTTP 端到端用例。
 *
 * 为什么必须有：这条端点此前零 e2e 覆盖，而它同时踩在四件极易静默坏掉的事上——
 * 1. `@SetMetadata(SSE_METADATA)` 让 `ApiResponseInterceptor` 放行，帧一旦被
 *    `{code,message,data}` 信封包住，前端解析器只会「收到一帧解析失败」而不是报错；
 * 2. 帧协议由控制器手工拼（`data: <json>\n\n` + 流尾 `data: [DONE]`），改一个换行
 *    前端就永久挂住等下一帧；
 * 3. 回答与用户提问各自落库的语义只在真实 DB 上才成立（事务 + 状态机）；
 * 4. 客户端中途断线必须止步于单条连接——写帧异常会被 RxJS 抛到宿主事件循环，
 *    撞上 `main.ts` 的 `uncaughtException` → `process.exit(1)`，把那一步做错就是整进程退出。
 *
 * 装配方式：用 `createE2eApp` 的 `configure` 把 `ModelClientFactory` 换成替身（其余
 * 装配——cookieParser、URI 版本化、全局守卫/拦截器/过滤器、真实 Postgres——全部照生产），
 * 于是断言的是「真实端点 + 真实落库」，只有模型出网这一段被替换。
 */

/** 替身模型本次要产出的分片计划：abort 用例靠 `delayMs` 制造可中断的窗口 */
type PlanChunk = { content: string; delayMs?: number };

let streamPlan: PlanChunk[] = [];
/** 分片放完之后抛出的错误：失败归因用例靠它制造「流内失败」 */
let streamError: Error | null = null;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * 替身对话客户端。`ChatStreamService` 只依赖 `client.stream()` 的异步迭代形状，
 * 而首条消息的标题生成（`ConversationTitleService`）另外依赖 `client.invoke()`——
 * 两个形状都必须实现，否则首轮问答会走「标题生成失败」的 warn 分支，用例就测不到真实装配。
 */
/** 被测服务真正消费的字段形状：标题生成只看 `invoke().content`，流式只看异步迭代的分片 */
interface FakeChatShape {
  invoke: () => Promise<{ content: unknown }>;
  stream: () => Promise<
    AsyncIterable<{ content: unknown; response_metadata?: unknown }>
  >;
}

const fakeChat: FakeChatShape = {
  invoke: () => Promise.resolve({ content: '流式标题' }),
  stream: () => {
    const chunks = [...streamPlan];
    return Promise.resolve(
      (async function* () {
        for (const chunk of chunks) {
          if (chunk.delayMs) await sleep(chunk.delayMs);
          yield { content: chunk.content };
        }
        // 已产出半截回答后失败：模拟供应商/地址守卫在流中途抛错
        if (streamError) throw streamError;
        // 真实 LangChain 的收尾分片只有元数据（content 为空、带 finish_reason）
        yield { content: '', response_metadata: { finish_reason: 'stop' } };
      })(),
    );
  },
};

/**
 * 与真实工厂的方法形状**同型**：`buildChat` 的入参或返回类型一变（例如新增必需参数、
 * 换掉 BaseChatModel），这里会在 typecheck 阶段报错，而不是运行期以
 * `undefined is not a function` 静默走 warn 分支。
 * 返回值上的断言无法避免：`BaseChatModel` 是 class，手写替身不可能完整实现它，
 * 因此只在**出口处**转换成真实返回类型，并把这个代价写在这里。
 */
const fakeFactory: Pick<ModelClientFactory, 'buildChat'> = {
  buildChat: () =>
    fakeChat as unknown as ReturnType<ModelClientFactory['buildChat']>,
};

/** SSE 帧的 JSON 形状（delta / done / error 三类，见 AiController.send 的 ApiOperation） */
interface StreamEvent {
  type: 'delta' | 'done' | 'error';
  requestId: string;
  role?: string;
  data: {
    content?: string;
    finish_reason?: string;
    truncated?: boolean;
    code?: number;
    message?: string;
  };
}

const DONE_FRAME = 'data: [DONE]';

type SseResult = {
  status: number;
  headers: IncomingHttpHeaders;
  /** 已收完的整帧（不含分隔用的空行） */
  frames: string[];
  /** 客户端主动断开时为 true */
  aborted: boolean;
};

/**
 * 用裸 `node:http` 发一条真实 SSE 请求：supertest 会把响应体整体缓冲后才交回，
 * 既看不到「逐帧到达」也做不到中途断开，所以这里自己读流并按 `\n\n` 切帧。
 *
 * @param onFrame 每收到一帧回调一次；返回 true 表示客户端立刻断开（中途 abort 用例）
 */
function postSse(options: {
  port: number;
  path: string;
  body: unknown;
  token: string;
  onFrame?: (frames: string[]) => boolean;
}): Promise<SseResult> {
  const payload = JSON.stringify(options.body);
  return new Promise<SseResult>((resolve, reject) => {
    let settled = false;
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      fn();
    };

    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: options.port,
        path: options.path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          Authorization: `Bearer ${options.token}`,
          Accept: 'text/event-stream',
        },
      },
      (res) => {
        res.setEncoding('utf8');
        const frames: string[] = [];
        let buffer = '';
        let aborted = false;
        const finish = (): void => {
          settle(() =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              frames,
              aborted,
            }),
          );
        };

        res.on('data', (chunk: string) => {
          buffer += chunk;
          for (;;) {
            const boundary = buffer.indexOf('\n\n');
            if (boundary < 0) break;
            frames.push(buffer.slice(0, boundary));
            buffer = buffer.slice(boundary + 2);
            if (options.onFrame?.(frames)) {
              aborted = true;
              req.destroy();
              return;
            }
          }
        });
        res.on('end', finish);
        // 客户端断开或服务端提前关连接都走这里收尾，已收到的帧仍可断言
        res.on('close', finish);
        res.on('error', finish);
      },
    );
    req.on('error', (err) => {
      settle(() => reject(err));
    });
    req.end(payload);
  });
}

/** 解析整帧为事件对象：每帧必须是单行 `data: <json>`，与控制器手工拼的格式一致 */
function eventsOf(frames: string[]): StreamEvent[] {
  return frames.map((frame) => {
    expect(frame.startsWith('data: ')).toBe(true);
    return JSON.parse(frame.slice('data: '.length)) as StreamEvent;
  });
}

type MessageRow = {
  role: string;
  content: string;
  status: string | null;
  thinking: string | null;
  truncated: boolean | null;
  error_code: number | null;
  error_message: string | null;
};

let dataSource: DataSource;

async function messageRows(conversationId: string): Promise<MessageRow[]> {
  return dataSource.query<MessageRow[]>(
    `SELECT role, content, status, thinking, truncated, error_code, error_message
       FROM ai_messages
      WHERE conversation_id = $1
      ORDER BY created_at ASC, id ASC`,
    [conversationId],
  );
}

/**
 * 等 fire-and-forget 的失败行落库（见 `ChatStreamService.saveFailure`）。
 *
 * `ChatStreamService.saveFailure` 刻意不 await（不能因为落库拖住/中断响应），所以这里
 * 只能观测「最终落库」这个结果。上界 2s：单条 INSERT 通常几十毫秒内完成，超时即说明
 * 「失败行没落库」这条契约破了——把已观测到的行带进错误信息，便于一眼看出是没写还是写错。
 */
async function waitForAiRow(conversationId: string): Promise<MessageRow[]> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const rows = await messageRows(conversationId);
    if (rows.some((row) => row.role === 'ai')) return rows;
    await sleep(20);
  }
  const observed = await messageRows(conversationId);
  throw new Error(
    `AI 行未在 2s 内落库：conversation=${conversationId} 已观测=${JSON.stringify(observed)}`,
  );
}

describe('AI streaming chat (e2e)', () => {
  let app: INestApplication<Server>;
  let server: Server;
  let port: number;
  let token: string;
  let userId: string;
  let modelProviderId: string;
  const suffix = randomUUID().slice(0, 8);

  const auth = () => ({ Authorization: `Bearer ${token}` });

  /** 建一条会话（真实 HTTP），返回会话 id */
  async function createConversation(): Promise<string> {
    const res = await request(server)
      .post('/v1/ai/conversations')
      .set(auth())
      .send({})
      .expect(201);
    return (res.body as ApiBody<{ id: string }>).data.id;
  }

  /** 发一条消息并收完整条流（真实 HTTP） */
  async function sendMessage(
    conversationId: string,
    content: string,
  ): Promise<SseResult> {
    return postSse({
      port,
      path: `/v1/ai/conversations/${conversationId}/messages`,
      body: { content, modelProviderId },
      token,
    });
  }

  beforeAll(async () => {
    ({ app, server, dataSource } = await createE2eApp((builder) =>
      builder.overrideProvider(ModelClientFactory).useValue(fakeFactory),
    ));
    // 裸 http / 限流用例都需要真实监听端口；supertest 复用同一地址，不会另起服务
    await app.listen(0);
    port = (server.address() as AddressInfo).port;

    const login = await registerAndLogin(server, `e2e_stream_${suffix}`);
    token = login.accessToken;
    userId = login.user.id;

    // 对话必须有一个属主可用的 LLM 模型：真实 HTTP 建一条（baseUrl 不会被真正访问，
    // 出网这一段已被上面的替身整体替换）
    const model = await request(server)
      .post('/v1/model-providers')
      .set(auth())
      .send({
        name: `stream_${suffix}`,
        type: 'llm',
        vendor: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        protocol: 'chat-completions',
        contextLength: 8192,
        apiKey: `sk-e2e-${suffix}-abcd`,
      })
      .expect(201);
    modelProviderId = (model.body as ApiBody<{ id: string }>).data.id;
  });

  afterAll(async () => {
    // 经仓储删除（与 request-limits.e2e-spec.ts 一致）：外键与级联由实体声明决定，
    // 新增关联表时不会漏删，也不用在这里维护表名与级联顺序。会话删除会带走 ai_messages。
    // 显式删消息，不依赖实体上的级联声明（直删绕过了应用层，onDelete 若是 SET NULL
    // 会留下孤儿行而不报错）
    const conversations = await dataSource
      .getRepository(Conversation)
      .find({ where: { userId }, select: { id: true } });
    if (conversations.length > 0) {
      await dataSource
        .getRepository(Message)
        .delete({ conversationId: In(conversations.map((c) => c.id)) });
    }
    await dataSource.getRepository(Conversation).delete({ userId });
    await dataSource.getRepository(ModelProvider).delete({ ownerId: userId });
    await dataSource.getRepository(User).delete({ id: userId });
    await app.close();
  });

  it('帧序列 delta→[DONE]、不被信封包裹、回答与提问各自落库且内容与 delta 拼接一致', async () => {
    streamPlan = [
      { content: '你好' },
      { content: '，我是' },
      { content: '流式替身' },
    ];
    const conversationId = await createConversation();
    const prompt = '给我讲一个很短的故事';

    const res = await sendMessage(conversationId, prompt);

    // 1) 响应头：SSE 协议特征（`no-transform` 防中间代理压缩/缓冲）。
    // 状态码是 201 而非 200：路由是 POST 且未加 `@HttpCode`，Nest 在进入处理器**之前**
    // 就把 statusCode 设成 201，随后 `flushHeaders()` 连同状态行一起发出——这是真实行为，
    // 前端按 `res.ok` 判定（201 属于 2xx），不要想当然按 200 写契约
    expect(res.status).toBe(201);
    expect(res.headers['content-type']).toBe('text/event-stream');
    expect(res.headers['cache-control']).toBe('no-cache, no-transform');
    expect(res.headers['x-accel-buffering']).toBe('no');

    // 2) 帧序列：3 个 delta + done + [DONE] 收尾，不多不少
    expect(res.frames).toHaveLength(5);
    expect(res.frames.at(-1)).toBe(DONE_FRAME);
    const events = eventsOf(res.frames.slice(0, -1));
    expect(events.map((event) => event.type)).toEqual([
      'delta',
      'delta',
      'delta',
      'done',
    ]);

    // 3) 首帧形状：严格字段集即「没有被 {code,message,data} 信封包住」的强证明
    const first = events[0];
    expect(Object.keys(first).sort()).toEqual([
      'data',
      'requestId',
      'role',
      'type',
    ]);
    expect(first.type).toBe('delta');
    expect(first.role).toBe('ai');
    expect(first.data).toEqual({ content: '你好' });
    // 同一轮的每一帧共用同一个 requestId（前端据此归属同一流）
    expect(new Set(events.map((event) => event.requestId)).size).toBe(1);
    expect(first.requestId).toMatch(/^[0-9a-f-]{36}$/);

    const deltas = events
      .filter((event) => event.type === 'delta')
      .map((event) => event.data.content ?? '');
    expect(deltas).toEqual(['你好', '，我是', '流式替身']);
    const answer = deltas.join('');

    // 4) done 帧：finish_reason 取模型分片的结束原因，未截断时不带 truncated
    const done = events.at(-1);
    expect(done?.type).toBe('done');
    expect(done?.role).toBe('ai');
    expect(done?.data).toEqual({ finish_reason: 'stop' });

    // 5) 落库：用户提问一行 + AI 回复一行，AI 内容与 delta 拼接逐字一致
    const rows = await messageRows(conversationId);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      role: 'user',
      content: prompt,
      status: null,
      thinking: null,
    });
    expect(rows[1]).toMatchObject({
      role: 'ai',
      content: answer,
      status: 'complete',
      thinking: null,
      truncated: false,
    });
    expect(rows[1].content).toBe('你好，我是流式替身');

    // 6) 首条消息的标题生成也走替身（invoke 形状），标题在流结束前已写回会话
    const conversations = await dataSource.query<{ title: string }[]>(
      'SELECT title FROM ai_conversations WHERE id = $1',
      [conversationId],
    );
    expect(conversations[0].title).toBe('流式标题');
  });

  it('失败归因落库：历史详情的文案与首轮 error 帧逐字一致（不回落笼统「生成失败」）', async () => {
    const blockedText =
      'API Base URL 指向私网/回环地址，该主机未被服务端放行；请改用公网地址或联系管理员';
    streamPlan = [{ content: '半截' }];
    streamError = new BaseUrlPrivateAddressError();
    const conversationId = await createConversation();

    try {
      const res = await sendMessage(conversationId, '私网地址用例的提问');
      const events = eventsOf(res.frames.slice(0, -1));
      expect(events.map((event) => event.type)).toEqual(['delta', 'error']);
      // 首轮那句可执行提示（用户实际看到的那一条）
      expect(events.at(-1)?.data).toEqual({
        code: ErrorCode.AI_BASE_URL_BLOCKED,
        message: blockedText,
      });

      // 落库：错误码与文案跟着失败的 AI 行一起持久化
      const rows = await waitForAiRow(conversationId);
      expect(rows[1]).toMatchObject({
        role: 'ai',
        content: '半截',
        status: 'failed',
        error_code: ErrorCode.AI_BASE_URL_BLOCKED,
        error_message: blockedText,
      });

      // 重开会话走的是会话详情（前端历史来源）：必须复现首轮同一句话，
      // 这正是「首轮显示私网提示、重开后变成生成失败」的回归点
      const detail = await request(server)
        .get(`/v1/ai/conversations/${conversationId}`)
        .set(auth())
        .expect(200);
      const messages = (
        detail.body as ApiBody<{
          messages: {
            role: string;
            content: string;
            status: string | null;
            errorCode: number | null;
            errorMessage: string | null;
          }[];
        }>
      ).data.messages;
      expect(messages.at(-1)).toMatchObject({
        role: 'ai',
        content: '半截',
        status: 'failed',
        errorCode: ErrorCode.AI_BASE_URL_BLOCKED,
        errorMessage: events.at(-1)?.data.message,
      });
    } finally {
      streamError = null;
    }
  });

  it('客户端中途断开：半截回答按 aborted 落库、进程存活且同会话可继续生成', async () => {
    streamPlan = [
      { content: '先' },
      { content: '后', delayMs: 200 },
      { content: '废', delayMs: 200 },
    ];
    const conversationId = await createConversation();
    const prompt = '断线用例的提问';

    // 收到第一帧就断开客户端：服务端 res 'close' → 退订 → AbortController.abort()
    const res = await postSse({
      port,
      path: `/v1/ai/conversations/${conversationId}/messages`,
      body: { content: prompt, modelProviderId },
      token,
      onFrame: (frames) => frames.length === 1,
    });
    expect(res.aborted).toBe(true);
    expect(res.frames).toHaveLength(1);
    const firstDelta = eventsOf(res.frames)[0];
    expect(firstDelta.type).toBe('delta');
    expect(firstDelta.data).toEqual({ content: '先' });

    // 落库语义按源码承诺：用户消息已在事务里落库；AI 行以 aborted 落库，
    // 内容是断线前已产出的部分（collected.answer 原地累积，中断不丢、也不补全）
    const rows = await waitForAiRow(conversationId);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ role: 'user', content: prompt });
    expect(rows[1]).toMatchObject({
      role: 'ai',
      content: '先',
      status: 'aborted',
      thinking: null,
    });

    // 断线不能把进程带走：写帧失败/退订若漏兜，异常会撞 uncaughtException → process.exit(1)
    await request(server).get('/v1/ai/conversations').set(auth()).expect(200);

    // 同会话可以继续生成：断线必须释放 in-flight 锁（否则后续请求恒拿到 BUSY）
    streamPlan = [{ content: '继续' }, { content: '成功' }];
    const second = await sendMessage(conversationId, '断线后继续');
    expect(second.frames.at(-1)).toBe(DONE_FRAME);
    const secondEvents = eventsOf(second.frames.slice(0, -1));
    expect(secondEvents.some((event) => event.type === 'error')).toBe(false);
    expect(
      secondEvents
        .filter((event) => event.type === 'delta')
        .map((event) => event.data.content)
        .join(''),
    ).toBe('继续成功');

    const finalRows = await messageRows(conversationId);
    expect(finalRows.map((row) => [row.role, row.status])).toEqual([
      ['user', null],
      ['ai', 'aborted'],
      ['user', null],
      ['ai', 'complete'],
    ]);
    expect(finalRows[3]).toMatchObject({ content: '继续成功' });
  });
});
