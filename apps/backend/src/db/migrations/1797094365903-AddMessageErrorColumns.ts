import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 失败消息的归因持久化：错误码 + 用户可见文案。
 *
 * 首轮流式只在 SSE error 帧里带这两项，历史读取此前只能按 `status` 回落成笼统的
 * 「生成失败」，重开会话后与首轮那句可执行提示（如 Base URL 未放行）不一致。
 * 两列都可空：只有失败/中断行（failed / aborted）写入，正常完成的行不写值。
 *
 * 生成器同时吐出了 `users` 的 email CHECK 约束（本地库尚未跑上一条迁移造成的
 * 存量漂移），与该约束已在 `AddUserEmailNormalizedCheck` 里定义的事实冲突，
 * 故这里删掉那段，只保留本实体的列变更。
 */
export class AddMessageErrorColumns1797094365903 implements MigrationInterface {
  name = 'AddMessageErrorColumns1797094365903';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "ai_messages" ADD "error_code" integer`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_messages" ADD "error_message" text`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "ai_messages" DROP COLUMN "error_message"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_messages" DROP COLUMN "error_code"`,
    );
  }
}
