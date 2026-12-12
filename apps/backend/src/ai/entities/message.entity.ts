import {
  ApiHideProperty,
  ApiProperty,
  ApiPropertyOptional,
} from '@nestjs/swagger';
import { Exclude } from 'class-transformer';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Conversation } from './conversation.entity.js';

export enum MessageRole {
  User = 'user',
  Ai = 'ai',
  System = 'system',
}

export enum MessageStatus {
  Complete = 'complete',
  Aborted = 'aborted',
  Failed = 'failed',
}

/** 会话内单条消息：角色 + 内容 + 生成状态；索引 (conversationId, createdAt) 支撑按时间正序拉取历史 */
@Entity('ai_messages')
@Index('IDX_ai_messages_conversation_created', ['conversationId', 'createdAt'])
export class Message {
  @ApiProperty({ description: '消息 ID' })
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ApiProperty({ description: '所属会话 ID' })
  @Column({ name: 'conversation_id', type: 'uuid' })
  conversationId: string;

  @ApiHideProperty()
  // 关系对象：出网与否由全局序列化拦截器依据 @Exclude 决定（@ApiHideProperty 只管 Swagger）
  @Exclude()
  // 单向多对一：`conversation_id` 的 FK 与 ON DELETE CASCADE 由本关系产生（删除会话时级联
  // 删消息靠它）。刻意只保留本侧、**不写反向 @OneToMany**：反向侧会让两个实体互相 import
  // 成环，踩中 tsc emitDecoratorMetadata 的 TDZ——属性类型会被编译成急切求值的
  // `__metadata("design:type", Conversation)`，在 conversation.entity 先被加载时求值到
  // 尚处 TDZ 的 Conversation，报 `Cannot access 'Conversation' before initialization`
  // （见 conversation.entity 类注释；vitest 走的 SWC 会带 typeof 守卫，故单测不复现）。
  @ManyToOne(() => Conversation, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'conversation_id' })
  conversation?: Conversation;

  @ApiProperty({ description: '角色', enum: MessageRole })
  @Column({ type: 'enum', enum: MessageRole })
  role: MessageRole;

  @ApiProperty({ description: '内容' })
  @Column({ type: 'text' })
  content: string;

  @ApiPropertyOptional({
    description: '思考过程（深度思考模型，可空）',
    type: String,
    nullable: true,
  })
  @Column({ type: 'text', nullable: true })
  thinking: string | null;

  @ApiProperty({ description: '生成状态', enum: MessageStatus, nullable: true })
  @Column({ type: 'enum', enum: MessageStatus, nullable: true })
  status: MessageStatus | null;

  @ApiPropertyOptional({
    description: '是否被长度截断（done_reason=length，可空）',
    type: Boolean,
    nullable: true,
  })
  @Column({ type: 'boolean', nullable: true })
  truncated: boolean | null;

  // 失败归因持久化：错误码 + 用户可见文案。首轮流式展示与刷新后的历史必须同一句话，
  // 只存文案不够——前端按码覆盖文案（超时/限流等），只存码也不够——凭证与 Base URL
  // 守卫的文案是服务端动态生成的。两者都落库，历史才能复现首轮那一条。
  @ApiPropertyOptional({
    description: '失败错误码（AI 流式错误码；成功消息为空）',
    type: Number,
    nullable: true,
  })
  @Column({ name: 'error_code', type: 'int', nullable: true })
  errorCode: number | null;

  @ApiPropertyOptional({
    description: '失败原因（与首轮流式展示一致的用户文案；成功消息为空）',
    type: String,
    nullable: true,
  })
  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage: string | null;

  @ApiProperty({ description: '创建时间' })
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
