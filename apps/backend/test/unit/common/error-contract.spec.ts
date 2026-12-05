import { BaseUrlBlockedError } from '@/common/base-url-blocked.error.js';
import { isInfrastructureError } from '@/common/db-error.js';
import {
  FIELD_LABELS,
  HTTP_STATUS_MESSAGES,
  RATE_LIMIT_MESSAGE,
  TYPE_CONSTRAINT_KEYS,
  TYPE_CONSTRAINT_MESSAGES,
  VALIDATION_MESSAGES,
  fieldLabel,
  unauthorizedMessage,
} from '@/common/messages.js';
import {
  blockedErrorMessage,
  providerErrorKind,
  providerErrorMessage,
} from '@/common/provider-error.js';
import { validationExceptionFactory } from '@/common/validation-exception-factory.js';
import {
  BadGatewayException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  type ValidationError,
} from '@nestjs/common';
import { QueryFailedError } from 'typeorm';

function error(
  property: string,
  constraints: Record<string, string>,
  extra?: Partial<ValidationError>,
): ValidationError {
  return {
    property,
    constraints,
    contexts: undefined,
    children: undefined,
    target: undefined,
    value: undefined,
    ...extra,
  };
}

function messageOf(errors: ValidationError[]): string {
  const exception = validationExceptionFactory(errors);
  const body = exception.getResponse() as { message?: string };
  return body.message ?? '';
}

describe('validationExceptionFactory', () => {
  it('英文默认提示转中文（isString + 标签映射）', () => {
    expect(
      messageOf([error('title', { isString: 'title must be a string' })]),
    ).toBe('标题应为文本');
  });

  it('带约束数值的模板不可达：数值文案为常量（本仓 DTO 未声明 validationOptions.context）', () => {
    // 手工构造 contexts 也不会有人消费：模板不再取约束数值，保持「过大/过长」常量文案
    expect(
      messageOf([
        error(
          'title',
          {
            maxLength: 'title must be shorter than or equal to 100 characters',
          },
          { contexts: { maxLength: { constraints: [100] } } },
        ),
      ]),
    ).toBe('标题过长');
  });

  it('类型类约束优先：null 命中 isString 而非注册在前的 min/max/length', () => {
    // 模拟 `{"name": null}` 的真实约束序（装饰器自下而上注册，maxLength 在前）：
    // 旧行为取第一个键报「名称过长」，对 null 是误导文案
    const maxWidthLengthName = error('name', {
      maxLength: 'name must be shorter than or equal to 100 characters',
      minLength: 'name must be longer than or equal to 1 characters',
      isString: 'name must be a string',
    });
    expect(messageOf([maxWidthLengthName])).toBe('名称应为文本');
    // 模拟注册序 min/max 在前、无任何类型类约束命中（matches 不属于类型类）：
    // 仍取第一个键，行为不变
    expect(
      messageOf([
        error('title', {
          maxLength: 'title must be shorter than or equal to 10 characters',
          matches: 'title must match a pattern',
        }),
      ]),
    ).toBe('标题过长');
  });

  it('缺失字段报「不能为空」而非「应为文本」（isNotEmpty 优先于 isString）', () => {
    // 模拟 POST {account: undefined}（装饰器自下而上注册，IsString 在前）：
    // isNotEmpty 与 isString 同失败，缺失比形态错更接近真实原因
    expect(
      messageOf([
        error('account', {
          isString: 'account must be a string',
          isNotEmpty: 'account should not be empty',
        }),
      ]),
    ).toBe('账号不能为空');
  });

  it('类型类优先清单由模板对象派生（不存在第二份需人工同步的表）', () => {
    expect([...TYPE_CONSTRAINT_KEYS]).toEqual(
      Object.keys(TYPE_CONSTRAINT_MESSAGES),
    );
    expect(
      TYPE_CONSTRAINT_KEYS.every(
        (key) => typeof VALIDATION_MESSAGES[key] === 'function',
      ),
    ).toBe(true);
  });

  it('每个模板都以字段标签产出非空文案（模板整体可被工厂消费）', () => {
    for (const [key, template] of Object.entries(VALIDATION_MESSAGES)) {
      expect(template('名称'), key).toContain('名称');
    }
  });

  it('contexts 缺失时降级为不带数值的文案', () => {
    expect(
      messageOf([
        error('pageSize', { max: 'pageSize must not be greater than 100' }),
      ]),
    ).toBe('每页条数过大');
  });

  it('DTO 自定义中文 message 原样保留', () => {
    expect(messageOf([error('cursor', { matches: '无效的分页游标' })])).toBe(
      '无效的分页游标',
    );
    expect(
      messageOf([
        error('username', { matches: '用户名仅支持字母数字下划线连字符' }),
      ]),
    ).toBe('用户名仅支持字母数字下划线连字符');
  });

  it('whitelist 报错转「不支持的参数」', () => {
    expect(
      messageOf([
        error('hacker', {
          whitelistValidation: 'property hacker should not exist',
        }),
      ]),
    ).toBe('不支持的参数：hacker');
  });

  it('嵌套 children 递归取第一个，标签用叶子字段', () => {
    expect(
      messageOf([
        error(
          'query',
          {},
          {
            children: [
              error('page', { isInt: 'page must be an integer number' }),
            ],
          },
        ),
      ]),
    ).toBe('页码应为整数');
  });

  it('只取第一个错误，不把整棵树抛给前端', () => {
    expect(
      messageOf([
        error('title', { isString: 'title must be a string' }),
        error('name', { isString: 'name must be a string' }),
      ]),
    ).toBe('标题应为文本');
  });

  it('未知约束键回退「参数不合法」', () => {
    expect(
      messageOf([
        error('file', { isSomethingNew: 'file failed isSomethingNew' }),
      ]),
    ).toBe('「文件」参数不合法');
  });

  it('空数组回退通用文案', () => {
    expect(messageOf([])).toBe('请求参数有误');
  });

  it('未收录字段名回退属性名本身', () => {
    expect(
      messageOf([
        error('weirdField', { isString: 'weirdField must be a string' }),
      ]),
    ).toBe('weirdField应为文本');
  });

  it('原型链字段名不泄漏函数源码（如 constructor）', () => {
    expect(
      messageOf([
        error('constructor', {
          whitelistValidation: 'property constructor should not exist',
        }),
      ]),
    ).toBe('不支持的参数：constructor');
  });
});

describe('providerErrorKind', () => {
  it('按 status 归类：401/403 无权限、404 接口不存在、429 限流、5xx 服务异常', () => {
    expect(providerErrorKind({ status: 401 })).toBe('unauthorized');
    expect(providerErrorKind({ status: 403 })).toBe('unauthorized');
    expect(providerErrorKind({ status: 404 })).toBe('notFound');
    expect(providerErrorKind({ status: 429 })).toBe('rateLimited');
    expect(providerErrorKind({ status: 500 })).toBe('serverError');
    expect(providerErrorKind({ status: 503 })).toBe('serverError');
  });

  it('网络类错误按文案归类', () => {
    expect(
      providerErrorKind(new Error('getaddrinfo ENOTFOUND api.example.com')),
    ).toBe('network');
    expect(providerErrorKind(new Error('fetch failed'))).toBe('network');
  });

  it('Ollama ResponseError 用 status_code 承载状态（429/5xx 也要归类）', () => {
    // ollama@0.6.3 的 ResponseError 只有 status_code，没有 status；
    // 只嗅探 status 会让 Ollama 的限流/服务异常全部回落「生成失败」
    expect(
      providerErrorKind(
        Object.assign(new Error('ollama 429'), { status_code: 429 }),
      ),
    ).toBe('rateLimited');
    expect(
      providerErrorKind(
        Object.assign(new Error('ollama 500'), { status_code: 500 }),
      ),
    ).toBe('serverError');
    expect(providerErrorKind({ statusCode: 404 })).toBe('notFound');
  });

  it('Nest HttpException 不参与供应商归类（应用内拒绝会带 status）', () => {
    // 404/401/502/503 的 HttpException 都带 status，误判会把「会话不存在」
    // 报成「接口或模型不存在，请检查 Base URL 与模型名」
    expect(providerErrorKind(new NotFoundException())).toBeNull();
    expect(providerErrorKind(new UnauthorizedException())).toBeNull();
    expect(providerErrorKind(new BadGatewayException())).toBeNull();
    expect(providerErrorKind(new ServiceUnavailableException())).toBeNull();
    expect(providerErrorMessage(new NotFoundException())).toBeNull();
  });

  it('未知错误返回 null（由调用方兜底），文案查表同样为 null', () => {
    expect(providerErrorKind(new Error('boom'))).toBeNull();
    expect(providerErrorKind(null)).toBeNull();
    expect(providerErrorMessage(new Error('boom'))).toBeNull();
  });

  it('文案可执行且与连接测试一致', () => {
    expect(providerErrorMessage({ status: 404 })).toBe(
      '接口或模型不存在，请检查 Base URL 与模型名',
    );
    expect(providerErrorMessage({ status: 429 })).toBe(
      '供应商限流，请稍后重试',
    );
  });
});

describe('blockedErrorMessage', () => {
  it('直接抛出的守卫错误返回原文案', () => {
    expect(blockedErrorMessage(new BaseUrlBlockedError('受限地址'))).toBe(
      '受限地址',
    );
  });

  it('沿 SDK 包装错误的 cause 链取原文案（可多层）', () => {
    const root = new BaseUrlBlockedError('API Base URL 返回重定向');
    const sdk = new Error('APIConnectionError', { cause: root });
    const langchain = new Error('wrapped', { cause: sdk });
    expect(blockedErrorMessage(langchain)).toBe('API Base URL 返回重定向');
  });

  it('不相关错误返回 null', () => {
    expect(blockedErrorMessage(new Error('boom'))).toBeNull();
    expect(blockedErrorMessage(null)).toBeNull();
  });
});

describe('isInfrastructureError', () => {
  it('QueryFailedError 一律视为基础设施错误', () => {
    const error = new QueryFailedError('SELECT 1', [], new Error('syntax'));
    expect(isInfrastructureError(error)).toBe(true);
  });

  it('约束违反（23xxx）即使包在 QueryFailedError 里也不算基础设施错误', () => {
    const unique = new QueryFailedError(
      'INSERT',
      [],
      Object.assign(new Error('duplicate key'), { code: '23505' }),
    );
    expect(isInfrastructureError(unique)).toBe(false);
  });

  it('连接/停机/资源不足/取消类 SQLSTATE 命中', () => {
    for (const code of [
      '08006',
      '57P01',
      '57P02',
      '57P03',
      '57P04',
      '53300',
      '57014',
    ]) {
      expect(
        isInfrastructureError(Object.assign(new Error('msg'), { code })),
      ).toBe(true);
    }
  });

  it('客户端网络码与业务码不算基础设施错误（避免把模型侧超时吞掉）', () => {
    for (const code of ['ETIMEDOUT', 'ECONNREFUSED', '23505']) {
      expect(
        isInfrastructureError(Object.assign(new Error('msg'), { code })),
      ).toBe(false);
    }
  });

  it('pg-pool 裸 Error 按文案兜底', () => {
    expect(
      isInfrastructureError(
        new Error('timeout exceeded when trying to connect'),
      ),
    ).toBe(true);
    expect(
      isInfrastructureError(new Error('client has already been released')),
    ).toBe(true);
    expect(isInfrastructureError(new Error('boom'))).toBe(false);
  });

  it('非 Error 返回 false', () => {
    expect(isInfrastructureError('oops')).toBe(false);
    expect(isInfrastructureError(undefined)).toBe(false);
  });
});

describe('messages', () => {
  it('RATE_LIMIT_MESSAGE 与 429 兜底同源', () => {
    expect(HTTP_STATUS_MESSAGES[429]).toBe(RATE_LIMIT_MESSAGE);
  });

  it('unauthorizedMessage 与 401 兜底同源（守卫只引用这一处）', () => {
    expect(unauthorizedMessage()).toBe(HTTP_STATUS_MESSAGES[401]);
  });

  it('fieldLabel：已知字段翻中文，未知回退属性名', () => {
    expect(fieldLabel('username')).toBe('用户名');
    expect(fieldLabel('weirdField')).toBe('weirdField');
  });

  it('fieldLabel：不命中原型链（constructor/toString/__proto__）', () => {
    for (const prop of ['constructor', 'toString', 'valueOf', '__proto__']) {
      expect(fieldLabel(prop)).toBe(prop);
    }
    // 映射表本身不含原型链上的键
    expect(Object.hasOwn(FIELD_LABELS, 'constructor')).toBe(false);
    expect(Object.hasOwn(FIELD_LABELS, 'toString')).toBe(false);
  });
});
