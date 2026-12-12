import { API_VERSION } from '@lucy/shared';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../common/decorators/current-user.decorator.js';
import { SuccessMessage } from '../common/decorators/success-message.decorator.js';
import { UUIDParam } from '../common/pipes/uuid-param.js';
import { CreateModelProviderDto } from './dto/create-model-provider.dto.js';
import {
  ModelProviderDefaultsDto,
  UpdateModelProviderDefaultsDto,
} from './dto/model-provider-defaults.dto.js';
import { ModelProviderListQueryDto } from './dto/model-provider-list-query.dto.js';
import {
  ModelProviderItemDto,
  ModelProviderListResultDto,
} from './dto/model-provider-list-result.dto.js';
import { ModelProviderTestResultDto } from './dto/model-provider-test-result.dto.js';
import {
  OllamaModelListDto,
  OllamaModelListQueryDto,
} from './dto/ollama-model-list.dto.js';
import { UpdateModelProviderDto } from './dto/update-model-provider.dto.js';
import { ModelConnectionService } from './model-connection.service.js';
import { ModelProviderDefaultsService } from './model-provider-defaults.service.js';
import { ModelProviderService } from './model-provider.service.js';
import { OllamaCatalogService } from './ollama-catalog.service.js';

@ApiTags('model-provider')
@ApiBearerAuth()
// 统一返回允许式 DTO（ModelProviderItemDto / ModelProviderListResultDto），不以实体当契约：
// 实体上的 API Key 密文/尾号即使漏标 @Exclude，也不会进入真实响应。
@Controller({ path: 'model-providers', version: API_VERSION })
export class ModelProviderController {
  constructor(
    private readonly service: ModelProviderService,
    // 默认模型是按类型聚合的另一份数据，与模型元信息 CRUD 分开
    private readonly defaults: ModelProviderDefaultsService,
    // 连接测试会真实发起外部调用，与元信息 CRUD 分属两件事，控制器分别注入
    private readonly connection: ModelConnectionService,
    // 本机 Ollama 模型目录同样是外呼，不是 CRUD
    private readonly ollama: OllamaCatalogService,
  ) {}

  @Post()
  @SuccessMessage('模型创建成功')
  @ApiOperation({ summary: '创建模型' })
  @ApiResponse({ status: 201, type: ModelProviderItemDto })
  create(
    @CurrentUser() user: CurrentUserPayload,
    @Body() dto: CreateModelProviderDto,
  ): Promise<ModelProviderItemDto> {
    return this.service.create(user.userId, dto);
  }

  @Get()
  @ApiOperation({
    summary: '模型列表（游标分页）',
    description: '仅返回当前用户创建的模型；用响应中的 nextCursor 翻页',
  })
  @ApiResponse({ status: 200, type: ModelProviderListResultDto })
  list(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: ModelProviderListQueryDto,
  ): Promise<ModelProviderListResultDto> {
    return this.service.list(user.userId, query);
  }

  // 静态路径必须声明在 `:id` 之前：否则 /model-providers/defaults 会被详情路由当成 id
  @Get('defaults')
  @ApiOperation({ summary: '默认模型设置' })
  @ApiResponse({ status: 200, type: ModelProviderDefaultsDto })
  getDefaults(
    @CurrentUser() user: CurrentUserPayload,
  ): Promise<ModelProviderDefaultsDto> {
    return this.defaults.list(user.userId);
  }

  @Put('defaults')
  @SuccessMessage('默认模型设置已保存')
  @ApiOperation({
    summary: '保存默认模型设置',
    description: '整体替换：提交未包含的类型视为清除',
  })
  @ApiResponse({ status: 200, type: ModelProviderDefaultsDto })
  @ApiResponse({ status: 400, description: '模型不存在、非属主或类型不匹配' })
  replaceDefaults(
    @CurrentUser() user: CurrentUserPayload,
    @Body() dto: UpdateModelProviderDefaultsDto,
  ): Promise<ModelProviderDefaultsDto> {
    return this.defaults.replace(user.userId, dto);
  }

  // 同样是静态路径，必须声明在 `:id` 之前
  @Get('ollama-models')
  // 端点级收紧：每次调用都会向用户填写的地址发起一次外呼（默认最长 15s）。
  // 与连接测试同属「外呼放大器」，但下拉自动加载要留出切换地址/刷新的余量，取 10/分钟。
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: '查询本机 Ollama 可用模型',
    description:
      '代查 GET {baseUrl}/api/tags，供表单下拉。地址与保存/连接同一套策略：私网/回环需服务端放行；取不到时返回错误而不是空列表',
  })
  @ApiResponse({ status: 200, type: OllamaModelListDto })
  @ApiResponse({
    status: 400,
    description: 'Base URL 非法，或指向未被服务端放行的私网/回环地址',
  })
  @ApiResponse({
    status: 502,
    description: '地址不可达或返回内容不是 Ollama 的模型列表',
  })
  @ApiResponse({ status: 504, description: '向该地址发起的外呼超时' })
  listOllamaModels(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: OllamaModelListQueryDto,
  ): Promise<OllamaModelListDto> {
    return this.ollama.list(query.baseUrl, user.userId);
  }

  @Get(':id')
  @ApiOperation({ summary: '模型详情' })
  @ApiResponse({ status: 200, type: ModelProviderItemDto })
  @ApiResponse({ status: 404, description: '模型不存在' })
  get(
    @CurrentUser() user: CurrentUserPayload,
    @UUIDParam('id') id: string,
  ): Promise<ModelProviderItemDto> {
    return this.service.get(user.userId, id);
  }

  @Patch(':id')
  @SuccessMessage('模型更新成功')
  @ApiOperation({
    summary: '更新模型',
    description: 'apiKey 省略表示保留原 Key；传值则覆盖',
  })
  @ApiResponse({ status: 200, type: ModelProviderItemDto })
  @ApiResponse({ status: 404, description: '模型不存在' })
  update(
    @CurrentUser() user: CurrentUserPayload,
    @UUIDParam('id') id: string,
    @Body() dto: UpdateModelProviderDto,
  ): Promise<ModelProviderItemDto> {
    return this.service.update(user.userId, id, dto);
  }

  @Delete(':id')
  @SuccessMessage('模型已删除')
  @ApiOperation({ summary: '删除模型' })
  @ApiResponse({ status: 200, description: '删除成功' })
  @ApiResponse({ status: 404, description: '模型不存在' })
  remove(@CurrentUser() user: CurrentUserPayload, @UUIDParam('id') id: string) {
    return this.service.remove(user.userId, id);
  }

  @Post(':id/test-connection')
  // 「测试」是只读语义的动作而非资源创建：显式 200，避免 Nest 对 POST 默认返回 201
  @HttpCode(HttpStatus.OK)
  // 端点级收紧：每次测试都会向用户配置的地址真实发起一次外呼（默认最长 15s）。
  // 全局 100/分钟对「外呼放大器」过宽——认证用户高频触发即可做资源消耗/端口探测，
  // 故按与 auth 端点相同的口径收到 5/分钟。
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  // 不设 @SuccessMessage：结果（成功/失败）由前端据 ok 自行提示，避免与全局成功桥重复
  @ApiOperation({
    summary: '测试连接',
    description:
      '用配置的 Key/Base URL/协议发起一次最小调用。返回 200 + ok 表达结论；不支持的类型与不可达地址都以 ok=false 返回',
  })
  @ApiResponse({ status: 200, type: ModelProviderTestResultDto })
  @ApiResponse({ status: 404, description: '模型不存在' })
  testConnection(
    @CurrentUser() user: CurrentUserPayload,
    @UUIDParam('id') id: string,
  ): Promise<ModelProviderTestResultDto> {
    return this.connection.test(user.userId, id);
  }
}
