import { MODEL_BASE_URL_MAX_LENGTH } from '@lucy/shared';
import { ApiProperty } from '@nestjs/swagger';
import { IsUrl, MaxLength } from 'class-validator';

/**
 * 查询本机 Ollama 可用模型。
 *
 * 地址走查询参数而不是路径标识：创建表单里模型尚未保存，还没有 id 可引用。
 * 校验口径与 CreateModelProviderDto.baseUrl 保持一致（含 require_tld: false，
 * 否则 `http://localhost:11434` 会被 validator.js 拒掉）。
 */
export class OllamaModelListQueryDto {
  @ApiProperty({
    description: 'API Base URL（http/https）',
    maxLength: MODEL_BASE_URL_MAX_LENGTH,
  })
  @IsUrl(
    {
      protocols: ['http', 'https'],
      require_protocol: true,
      require_tld: false,
    },
    { message: 'API Base URL 必须是 http/https 协议的合法地址' },
  )
  @MaxLength(MODEL_BASE_URL_MAX_LENGTH)
  baseUrl: string;
}

/** 单个本机模型：只暴露下拉与回填用得上的字段，不把 /api/tags 的原始结构透出 */
export class OllamaModelItemDto {
  @ApiProperty({ description: '模型名（可直接填入「模型名称」）' })
  name: string;

  @ApiProperty({
    description: '参数规模，如 9.7B；取不到时为 null',
    type: String,
    nullable: true,
  })
  parameterSize: string | null;

  @ApiProperty({
    description: '量化级别，如 Q4_K_M；取不到时为 null',
    type: String,
    nullable: true,
  })
  quantizationLevel: string | null;

  @ApiProperty({
    description: '模型自带上下文长度（token），0 表示该 Ollama 版本未提供',
    example: 262144,
  })
  contextLength: number;

  @ApiProperty({
    description:
      'Ollama capabilities（completion / embedding / vision / tools …）',
    type: [String],
    example: ['completion', 'tools'],
  })
  capabilities: string[];
}

export class OllamaModelListDto {
  @ApiProperty({
    description:
      '本机可用模型。地址不可达或返回非 Ollama 应答时接口直接返回错误，不用空列表掩盖',
    type: [OllamaModelItemDto],
  })
  models: OllamaModelItemDto[];
}
