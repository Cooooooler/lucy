// 按能力组织：本文件覆盖同一能力域下的多个实现。
// 不按源文件一对一拆分，否则测试数量会随源文件数线性膨胀。

import { MODEL_CREDENTIAL_MESSAGES } from '@/common/messages.js';
import {
  apiKeyLast4,
  decryptApiKey,
  deriveKey,
  encryptApiKey,
  maskApiKey,
} from '@/model-provider/api-key-cipher.js';
import { ApiKeyCipher } from '@/model-provider/api-key-cipher.service.js';
import { ModelCredentialError } from '@/model-provider/model-credential.error.js';
import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';

describe('model-secrets', () => {
  describe('api-key-cipher', () => {
    describe('api-key-cipher', () => {
      const key = deriveKey('test-model-provider-secret-32-chars-long');

      it('派生出 32 字节定长密钥', () => {
        expect(key.length).toBe(32);
        // 同一密钥串派生结果稳定，不同串不同
        expect(
          deriveKey('a'.repeat(32)).equals(deriveKey('b'.repeat(32))),
        ).toBe(false);
      });

      it('加解密往返还原明文', () => {
        const plain = 'sk-1234567890abcdefghijklmn';
        const payload = encryptApiKey(plain, key);
        expect(payload).not.toContain(plain);
        expect(decryptApiKey(payload, key)).toBe(plain);
      });

      it('同一明文两次加密得到不同密文（随机 IV）', () => {
        const a = encryptApiKey('sk-same', key);
        const b = encryptApiKey('sk-same', key);
        expect(a).not.toBe(b);
        expect(decryptApiKey(a, key)).toBe('sk-same');
        expect(decryptApiKey(b, key)).toBe('sk-same');
      });

      it('密文被篡改时解密抛错（GCM 认证失败）', () => {
        const payload = encryptApiKey('sk-secret', key);
        const parts = payload.split('.');
        parts[2] = Buffer.from('tampered').toString('base64');
        expect(() => decryptApiKey(parts.join('.'), key)).toThrow();
      });

      it('格式非法时抛错', () => {
        expect(() => decryptApiKey('not-a-payload', key)).toThrow();
      });

      it('密钥不匹配时解密抛错', () => {
        const payload = encryptApiKey('sk-secret', key);
        const otherKey = deriveKey('another-secret-another-secret-32chars');
        expect(() => decryptApiKey(payload, otherKey)).toThrow();
      });

      it('last4 取末四位；短明文（≤4 位）不回显，避免泄漏整把 Key', () => {
        expect(apiKeyLast4('sk-1234567890abcd')).toBe('abcd');
        // ≤4 位时「末 4 位」即整把 Key，落库/回显都会全泄露，宁可不展示
        expect(apiKeyLast4('abcd')).toBe('');
        expect(apiKeyLast4('abc')).toBe('');
        expect(maskApiKey('abcd')).toBe('••••••abcd');
        expect(maskApiKey('')).toBe('');
      });
    });
  });

  describe('api-key-cipher.service', () => {
    const SECRET =
      'b7f1c2a94e6d8035af19c4de72b0a8f3e5d61c09ab47382f6d90e1c4b8a72f35';
    const cipher = new ApiKeyCipher({
      getOrThrow: (key: string) => {
        if (key === 'MODEL_PROVIDER_SECRET_KEY') return SECRET;
        throw new Error(`unexpected ${key}`);
      },
    } as unknown as ConfigService);

    describe('ApiKeyCipher.decrypt', () => {
      it('正常往返：encrypt 后 decrypt 还原明文', () => {
        const enc = cipher.encrypt('sk-test-abcdef');
        expect(cipher.decrypt(enc)).toBe('sk-test-abcdef');
      });

      it('密钥不匹配（密文由旧 secret 加密）：GCM 认证失败，抛 ModelCredentialError(decrypt-failed)（连接测试据此单独归因平台密钥问题）', () => {
        // 密钥轮换的真实形态：老 secret 加密的密文用新 secret 解。密文各段长度都合法，
        // 只有认证标签对不上——必须走到 decipher.final() 才失败（格式/参数非法是另一条分支）
        const rotated = new ApiKeyCipher({
          getOrThrow: () => `${SECRET.slice(0, -8)}deadbeef`,
        } as unknown as ConfigService);
        const payload = rotated.encrypt('sk-test-abcdef');
        let caught: unknown;
        try {
          cipher.decrypt(payload);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(ModelCredentialError);
        const reason = (caught as ModelCredentialError).reason;
        expect(reason).toBe('decrypt-failed');
        expect((caught as ModelCredentialError).message).toContain(
          'API Key 解密失败',
        );
        // 断言确实是认证失败语义，而不是被长度/格式校验提前拦下
        expect((caught as ModelCredentialError).message).not.toMatch(
          /格式非法|参数非法/,
        );
        expect(
          ((caught as ModelCredentialError).cause as Error).message,
        ).toMatch(/authenticate|unable to|bad decrypt/i);
        expect(
          MODEL_CREDENTIAL_MESSAGES[(caught as ModelCredentialError).reason],
        ).toBe('平台密钥已变更，请重新保存 API Key');
      });

      it('密文长度/格式非法：归因 corrupt（不是密钥轮换），提示重存而非「平台密钥已变更」', () => {
        // 各段 base64 合法但 iv 只有 0 字节：参数校验分支，与 GCM 认证失败是两回事
        let caught: unknown;
        try {
          cipher.decrypt(`0.0.${'A'.repeat(8)}`);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(ModelCredentialError);
        expect((caught as ModelCredentialError).reason).toBe('corrupt');
        expect((caught as ModelCredentialError).message).toContain(
          '加密的 API Key 参数非法',
        );
        expect(
          MODEL_CREDENTIAL_MESSAGES[(caught as ModelCredentialError).reason],
        ).toBe('API Key 密文损坏，请重新保存');
      });

      it('解密失败不改写原始语义：错误信息带原始 message（如「加密的 API Key 格式非法」）', () => {
        let caught: unknown;
        try {
          cipher.decrypt('not-a-valid-payload');
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(ModelCredentialError);
        expect((caught as ModelCredentialError).reason).toBe('corrupt');
        expect((caught as ModelCredentialError).message).toContain(
          '加密的 API Key 格式非法',
        );
      });

      it('密钥派生相同：换实例也能解（同派生逻辑不变量）', () => {
        const other = new ApiKeyCipher({
          getOrThrow: () => SECRET,
        } as unknown as ConfigService);
        expect(other.decrypt(cipher.encrypt('sk-test-abcdef'))).toBe(
          'sk-test-abcdef',
        );
        expect(deriveKey(SECRET).length).toBe(32);
      });
    });
  });
});
