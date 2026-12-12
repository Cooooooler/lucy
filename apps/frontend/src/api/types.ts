import type { components } from '@lucy/shared';

// API 契约类型：从后端 Swagger 生成的 components.schemas 派生，勿手改字段。
// User 现映射到后端允许式契约 UserListItemDto（auth 注册/登录/me 与 users 各端点共用），
// 不再指向已不再作为响应类型出网的 User 实体（其 passwordHash 不应进入契约）。
export type User = components['schemas']['UserListItemDto'];
export type UpdateUserStatusRequest =
  components['schemas']['UpdateUserStatusDto'];
export type UpdateUserRoleRequest = components['schemas']['UpdateUserRoleDto'];
export type HealthResult = components['schemas']['HealthResultDto'];
export type RefreshResult = components['schemas']['RefreshResultDto'];
export type LoginResult = components['schemas']['LoginResultDto'];
export type LoginRequest = components['schemas']['LoginDto'];
export type RegisterRequest = components['schemas']['RegisterDto'];
export type SendMessageRequest = components['schemas']['SendMessageDto'];
export type RenameConversationRequest =
  components['schemas']['RenameConversationDto'];
// 会话**详情**契约（ConversationDetailDto）：会话项字段 + messages，后端已不再返回实体
export type Conversation = components['schemas']['ConversationDetailDto'];
// 会话**列表项**契约（ConversationItemDto）：允许式白名单，刻意不含 userId 等实体字段，
// 与详情契约 Conversation（ConversationDetailDto）区分开
export type ConversationItem = components['schemas']['ConversationItemDto'];
// 消息项契约（MessageItemDto）：后端详情/流式落库后返回的消息白名单，不再指向 Message 实体
export type Message = components['schemas']['MessageItemDto'];
export type MessageRole = Message['role'];
export type MessageStatus = Message['status'];

// 知识库：契约类型来自后端 Swagger 生成的 components.schemas。
// 后端已改用允许式契约 KnowledgeBaseItemDto（不再拿实体当契约），
// 字段集在所有端点一致，likeCount/isLiked 因此是必填而非可选。
export type KnowledgeBase = components['schemas']['KnowledgeBaseItemDto'];
export type KnowledgeBaseVisibility = KnowledgeBase['visibility'];
export type KnowledgeRetrievalMode = KnowledgeBase['retrievalMode'];
export type CreateKnowledgeBaseRequest =
  components['schemas']['CreateKnowledgeBaseDto'];
export type UpdateKnowledgeBaseRequest =
  components['schemas']['UpdateKnowledgeBaseDto'];

// KnowledgeDocument：详情/上传响应契约（KnowledgeDocumentDetailDto），
// 由后端 @ApiResponse({ type }) 生成——含解析全文 content；列表项见下面的 ListItem。
export type KnowledgeDocument =
  components['schemas']['KnowledgeDocumentDetailDto'];

// KnowledgeDocumentListItem：文档**列表项**契约（KnowledgeDocumentListItemDto），
// 刻意不含解析全文 content——列表接口做列投影，content 只由详情接口返回
export type KnowledgeDocumentListItem =
  components['schemas']['KnowledgeDocumentListItemDto'];

// 模型供应商：契约类型来自后端 Swagger 生成的 components.schemas。
// 后端用允许式 DTO（ModelProviderItemDto），API Key 只回显脱敏串 apiKeyMasked，
// 明文/密文都不在契约内。
export type ModelProvider = components['schemas']['ModelProviderItemDto'];
export type ModelProviderType = ModelProvider['type'];
export type ModelProviderVendor = ModelProvider['vendor'];
export type ModelProviderProtocol = ModelProvider['protocol'];
export type CreateModelProviderRequest =
  components['schemas']['CreateModelProviderDto'];
export type UpdateModelProviderRequest =
  components['schemas']['UpdateModelProviderDto'];
export type TestConnectionResult =
  components['schemas']['ModelProviderTestResultDto'];
export type ModelProviderDefaultItem =
  components['schemas']['ModelProviderDefaultItemDto'];
export type ModelProviderDefaults =
  components['schemas']['ModelProviderDefaultsDto'];
export type UpdateModelProviderDefaultsRequest =
  components['schemas']['UpdateModelProviderDefaultsDto'];
// 本机 Ollama 模型目录：表单下拉用，字段由后端从 /api/tags 归一而来
export type OllamaModel = components['schemas']['OllamaModelItemDto'];
export type OllamaModelList = components['schemas']['OllamaModelListDto'];
