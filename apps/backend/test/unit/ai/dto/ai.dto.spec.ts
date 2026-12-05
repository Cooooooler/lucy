import { RenameConversationDto } from '@/ai/dto/rename-conversation.dto.js';
import { SendMessageDto } from '@/ai/dto/send-message.dto.js';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

const MODEL_ID = '00000000-0000-4000-8000-000000000000';

describe('SendMessageDto', () => {
  it('content 必填，为空校验失败', async () => {
    const dto = plainToInstance(SendMessageDto, { content: '' });
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it('content 合法，modelProviderId 可选', async () => {
    expect(
      await validate(plainToInstance(SendMessageDto, { content: 'hi' })),
    ).toHaveLength(0);
    expect(
      await validate(
        plainToInstance(SendMessageDto, {
          content: 'hi',
          modelProviderId: MODEL_ID,
        }),
      ),
    ).toHaveLength(0);
  });

  it('modelProviderId 非 uuid 校验失败', async () => {
    const dto = plainToInstance(SendMessageDto, {
      content: 'hi',
      modelProviderId: 'not-a-uuid',
    });
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it('reasoning 可选，布尔值通过校验', async () => {
    expect(
      await validate(plainToInstance(SendMessageDto, { content: 'hi' })),
    ).toHaveLength(0);
    expect(
      await validate(
        plainToInstance(SendMessageDto, { content: 'hi', reasoning: true }),
      ),
    ).toHaveLength(0);
    // 非布尔（字符串）校验失败
    expect(
      await validate(
        plainToInstance(SendMessageDto, { content: 'hi', reasoning: 'yes' }),
      ),
    ).not.toHaveLength(0);
  });
});

describe('RenameConversationDto', () => {
  it('title 为空校验失败', async () => {
    expect(
      await validate(plainToInstance(RenameConversationDto, { title: '' })),
    ).not.toHaveLength(0);
  });

  it('title 合法通过', async () => {
    expect(
      await validate(
        plainToInstance(RenameConversationDto, { title: '新标题' }),
      ),
    ).toHaveLength(0);
  });

  it('title 超 50 字符校验失败', async () => {
    expect(
      await validate(
        plainToInstance(RenameConversationDto, { title: 'x'.repeat(51) }),
      ),
    ).not.toHaveLength(0);
  });
});
