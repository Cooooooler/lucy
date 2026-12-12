import {
  BaseUrlBlockedError,
  BaseUrlPrivateAddressError,
} from '@/common/base-url-blocked.error.js';
import {
  assertBaseUrlHostAllowed,
  publicOnlyBaseUrlPolicy,
  resolveAllowedAddresses,
  type BaseUrlPolicy,
} from '@/common/base-url-guard.js';
import { isBlockedAddress, isPrivateAddress } from '@/common/ip-address.js';
import {
  isAllowlistedHost,
  isValidAllowlistHost,
  normalizeAllowlistHost,
  parsePrivateHostAllowlist,
} from '@/common/outbound-allowlist.js';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('node:dns/promises', () => ({ lookup }));

/** 受信来源（服务端自配 tokenizer）的策略：私网/回环整体放行 */
const permissive: BaseUrlPolicy = { allowPrivateHosts: true };
/** 模型供应商的策略：只许公网（私网需显式白名单） */
const strict: BaseUrlPolicy = { allowPrivateHosts: false };

describe('assertBaseUrlHostAllowed（放行私网的策略）', () => {
  it.each([
    'https://api.openai.com/v1',
    'https://api.anthropic.com',
    'http://localhost:11434',
    'http://127.0.0.1:1/v1',
    'http://192.168.1.10:11434/v1',
    'http://[::1]:11434',
    // 域名恰好以 169.254. 开头不是 IP 字面量，不能被前缀规则误杀
    'http://169.254.cdn.example.com/',
  ])('放行公网/回环/私网主机：%s', (url) => {
    expect(() => assertBaseUrlHostAllowed(url, permissive)).not.toThrow();
  });

  it.each([
    ['IPv4 链路本地/元数据', 'http://169.254.169.254/latest/meta-data'],
    ['未指定地址 IPv4', 'http://0.0.0.0/'],
    ['未指定地址 IPv6', 'http://[::]/'],
    ['IPv4 链路本地/元数据（FQDN 尾点）', 'http://169.254.169.254./'],
    ['阿里云 ECS 元数据', 'http://100.100.100.200/latest/meta-data'],
    ['IPv4 十进制写法（URL 归一化后仍拦截）', 'http://2852039166/'],
    ['GCP 元数据主机名', 'http://metadata.google.internal/computeMetadata/v1/'],
    ['GCP 元数据主机名（FQDN 尾点）', 'http://metadata.google.internal./'],
    ['IPv6 链路本地', 'http://[fe80::1]/'],
    ['AWS 元数据 IPv6', 'http://[fd00:ec2::254]/'],
    ['IPv4 映射的链路本地', 'http://[::ffff:169.254.169.254]/'],
    ['IPv4 映射的阿里云元数据', 'http://[::ffff:100.100.100.200]/'],
    ['NAT64 内嵌阿里云元数据', 'http://[64:ff9b::100.100.100.200]/'],
    ['6to4 内嵌阿里云元数据', 'http://[2002:6464:64c8::]/'],
    ['IPv4 兼容写法', 'http://[::a9fe:a9fe]/'],
    ['6to4 内嵌链路本地', 'http://[2002:a9fe:a9fe::]/'],
    ['Teredo 服务器为链路本地', 'http://[2001:0:a9fe:a9fe::]/'],
    ['NAT64 内嵌链路本地', 'http://[64:ff9b::a9fe:a9fe]/'],
  ])('拒绝受限主机（私网策略也不放行）：%s', (_label, url) => {
    expect(() => assertBaseUrlHostAllowed(url, permissive)).toThrow(
      BaseUrlBlockedError,
    );
  });
});

describe('publicOnlyBaseUrlPolicy（用户可填 baseUrl 的策略合成）', () => {
  it.each([
    ['回环 IPv4', 'http://127.0.0.1:11434/v1'],
    ['localhost 主机名', 'http://localhost:11434/v1'],
    ['10/8 私网', 'http://10.0.0.5/v1'],
    ['192.168/16 私网', 'http://192.168.1.10:8080/v1'],
    ['IPv6 ULA', 'http://[fc00::1]/'],
  ])('OUTBOUND_ALLOW_PRIVATE 打开即整体放行：%s', (_label, url) => {
    const opened = publicOnlyBaseUrlPolicy(undefined, {
      allowPrivateHosts: true,
    });
    expect(() => assertBaseUrlHostAllowed(url, opened)).not.toThrow();
  });

  it('全局开关也不解除链路本地/云元数据拦截', () => {
    const opened = publicOnlyBaseUrlPolicy(undefined, {
      allowPrivateHosts: true,
    });
    expect(() =>
      assertBaseUrlHostAllowed(
        'http://169.254.169.254/latest/meta-data',
        opened,
      ),
    ).toThrow(BaseUrlBlockedError);
    expect(() =>
      assertBaseUrlHostAllowed(
        'http://metadata.google.internal/computeMetadata/v1/',
        opened,
      ),
    ).toThrow(BaseUrlBlockedError);
  });

  it('开关缺省关闭：行为与显式 false 一致（白名单仍单独生效）', () => {
    expect(publicOnlyBaseUrlPolicy()).toEqual({
      allowPrivateHosts: false,
      allowedPrivateHosts: undefined,
    });
    const allowlisted = publicOnlyBaseUrlPolicy(
      parsePrivateHostAllowlist('vllm.lan'),
    );
    expect(allowlisted.allowPrivateHosts).toBe(false);
    expect(() =>
      assertBaseUrlHostAllowed('http://vllm.lan:8000/v1', allowlisted),
    ).not.toThrow();
    expect(() =>
      assertBaseUrlHostAllowed('http://192.168.1.10:8000/v1', allowlisted),
    ).toThrow(BaseUrlPrivateAddressError);
  });
});

describe('assertBaseUrlHostAllowed（仅公网策略：云端 vendor）', () => {
  it.each([
    ['api.openai.com', 'https://api.openai.com/v1'],
    ['api.anthropic.com', 'https://api.anthropic.com'],
    ['公网 IP', 'http://8.8.8.8/v1'],
  ])('放行公网主机：%s', (_label, url) => {
    expect(() => assertBaseUrlHostAllowed(url, strict)).not.toThrow();
  });

  it.each([
    ['回环 IPv4', 'http://127.0.0.1:11434/v1'],
    // RFC 6761 保留名：保存期不解析 DNS 也要拦住
    ['localhost 主机名', 'http://localhost:11434/v1'],
    ['localhost（FQDN 尾点）', 'http://localhost./'],
    ['*.localhost 主机名', 'http://ollama.localhost:11434/v1'],
    ['10/8 私网', 'http://10.0.0.5/v1'],
    ['172.16/12 私网', 'http://172.20.1.1/v1'],
    ['192.168/16 私网', 'http://192.168.1.10:8080/v1'],
    ['CGNAT', 'http://100.64.0.1/'],
    ['基准测试段', 'http://198.18.0.1/'],
    ['IPv6 回环', 'http://[::1]:11434'],
    ['IPv6 ULA', 'http://[fc00::1]/'],
    ['IPv4 映射的回环', 'http://[::ffff:127.0.0.1]/'],
    ['NAT64 内嵌私网', 'http://[64:ff9b::192.168.1.10]/'],
    ['6to4 内嵌私网', 'http://[2002:0a00:0001::]/'],
  ])('拒绝私网/回环主机：%s', (_label, url) => {
    expect(() => assertBaseUrlHostAllowed(url, strict)).toThrow(
      BaseUrlPrivateAddressError,
    );
  });

  it('白名单按配置里书写的主机名/字面量放行，但不解除元数据拦截', () => {
    const policy: BaseUrlPolicy = {
      allowPrivateHosts: false,
      allowedPrivateHosts: new Set(['vllm.lan', '192.168.1.10', '::1']),
    };
    expect(() =>
      assertBaseUrlHostAllowed('http://vllm.lan:8000/v1', policy),
    ).not.toThrow();
    // FQDN 尾点按同一归一化与白名单匹配
    expect(() =>
      assertBaseUrlHostAllowed('http://vllm.lan.:8000/v1', policy),
    ).not.toThrow();
    // 显式列出的 localhost 也放行（运维自担）
    expect(() =>
      assertBaseUrlHostAllowed('http://localhost:8000/v1', {
        allowPrivateHosts: false,
        allowedPrivateHosts: new Set(['localhost']),
      }),
    ).not.toThrow();
    // 回环地址等价：白名单写 127.0.0.1 时，用 localhost 的配置保存期也要放行
    expect(() =>
      assertBaseUrlHostAllowed('http://localhost:8000/v1', {
        allowPrivateHosts: false,
        allowedPrivateHosts: new Set(['127.0.0.1']),
      }),
    ).not.toThrow();
    expect(() =>
      assertBaseUrlHostAllowed('http://app.localhost/v1', {
        allowPrivateHosts: false,
        allowedPrivateHosts: new Set(['::1']),
      }),
    ).not.toThrow();
    // 反向也等价：白名单写 localhost 时，回环 IP 形式的 baseUrl 同样放行
    expect(() =>
      assertBaseUrlHostAllowed('http://127.0.0.1:8000/v1', {
        allowPrivateHosts: false,
        allowedPrivateHosts: new Set(['localhost']),
      }),
    ).not.toThrow();
    expect(() =>
      assertBaseUrlHostAllowed('http://[::1]:8000/v1', {
        allowPrivateHosts: false,
        allowedPrivateHosts: new Set(['localhost']),
      }),
    ).not.toThrow();
    expect(() =>
      assertBaseUrlHostAllowed('http://192.168.1.10:8000/v1', policy),
    ).not.toThrow();
    expect(() =>
      assertBaseUrlHostAllowed('http://[::1]:11434/v1', policy),
    ).not.toThrow();
    // 白名单只解除「私网/回环」，链路本地与云元数据始终拦截
    expect(() =>
      assertBaseUrlHostAllowed('http://169.254.169.254/', policy),
    ).toThrow(BaseUrlBlockedError);
    // 同网段但未列出的地址仍拒绝
    expect(() =>
      assertBaseUrlHostAllowed('http://192.168.1.11/', policy),
    ).toThrow(BaseUrlPrivateAddressError);
  });
});

describe('isBlockedAddress（DNS 解析结果可能是点分内嵌形式）', () => {
  it.each([
    '169.254.169.254',
    '100.100.100.200',
    '0.0.0.0',
    '::',
    '::ffff:100.100.100.200',
    '64:ff9b::100.100.100.200',
    '2002:6464:64c8::',
    '::ffff:169.254.169.254',
    '::ffff:0:169.254.169.254',
    '64:ff9b::169.254.169.254',
    '64:ff9b:1::169.254.169.254',
    '::169.254.169.254',
    '2002:a9fe:a9fe::',
    '2001:0:a9fe:a9fe::',
    'fe80::1',
    'fd00:ec2::254',
  ])('受限地址：%s', (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each([
    '8.8.8.8',
    // 只拦精确的元数据端点，同 /24 的 CGNAT/Tailscale 地址仍放行
    '100.100.100.201',
    '::1',
    '::ffff:8.8.8.8',
    '64:ff9b::8.8.8.8',
    '2001:4860:4860::8888',
  ])('非受限地址：%s', (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });
});

describe('isPrivateAddress（仅公网策略下要额外拦截的地址）', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.0.1',
    '0.0.0.0',
    '100.64.0.1',
    '169.254.1.1',
    '198.19.255.255',
    '192.0.0.1',
    '192.0.2.1',
    '192.88.99.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fc00::1',
    'fd12::1',
    'fe80::1',
    'fec0::1',
    'ff02::1',
    '2001:db8::1',
    '::ffff:127.0.0.1',
    '2002:7f00:0001::',
    '64:ff9b::10.0.0.1',
    '64:ff9b:1::10.0.0.1',
  ])('非公网：%s', (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    // 边界外：172.32/12 之外、CGNAT 之后的 100.128/、192.169/
    '172.32.0.1',
    '100.128.0.1',
    '192.169.0.1',
    '198.20.0.1',
    '::ffff:8.8.8.8',
    '2001:4860:4860::8888',
  ])('公网：%s', (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });
});

describe('resolveAllowedAddresses（解析后校验，供连接期钉住地址）', () => {
  beforeEach(() => vi.clearAllMocks());

  it('域名解析到链路本地 → 拒绝（字面量校验发现不了）', async () => {
    lookup.mockResolvedValue([{ address: '169.254.169.254', family: 4 }]);
    await expect(
      resolveAllowedAddresses('attacker.example', strict),
    ).rejects.toThrow(BaseUrlBlockedError);
    expect(lookup).toHaveBeenCalledWith('attacker.example', {
      all: true,
      verbatim: true,
    });
  });

  it('多个解析结果里任一命中受限地址即拒绝（含内嵌 IPv4 的 IPv6）', async () => {
    lookup.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '64:ff9b::169.254.169.254', family: 6 },
    ]);
    await expect(
      resolveAllowedAddresses('dual.example', permissive),
    ).rejects.toThrow(BaseUrlBlockedError);
  });

  it('解析到公网地址 → 返回已校验地址（供连接钉住）', async () => {
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    await expect(
      resolveAllowedAddresses('api.example.com', strict),
    ).resolves.toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('仅公网策略：解析到私网地址即拒绝（字面量校验发现不了）', async () => {
    lookup.mockResolvedValue([{ address: '192.168.1.5', family: 4 }]);
    await expect(
      resolveAllowedAddresses('intranet.example', strict),
    ).rejects.toThrow(BaseUrlPrivateAddressError);
  });

  it('放行私网的策略：解析到私网地址仍返回', async () => {
    lookup.mockResolvedValue([{ address: '10.0.0.8', family: 4 }]);
    await expect(
      resolveAllowedAddresses('ollama.lan', permissive),
    ).resolves.toEqual([{ address: '10.0.0.8', family: 4 }]);
  });

  it('白名单按 IP 放行时，域名解析到该 IP 也放行并回调审计', async () => {
    const policy: BaseUrlPolicy = {
      allowPrivateHosts: false,
      allowedPrivateHosts: new Set(['192.168.1.20']),
    };
    const onAllowlistedAddress = vi.fn();
    lookup.mockResolvedValue([{ address: '192.168.1.20', family: 4 }]);
    await expect(
      resolveAllowedAddresses('vllm.lan', policy, onAllowlistedAddress),
    ).resolves.toEqual([{ address: '192.168.1.20', family: 4 }]);
    expect(onAllowlistedAddress).toHaveBeenCalledWith('192.168.1.20');

    // 不在白名单里的解析结果仍拒绝，且不触发审计
    lookup.mockResolvedValue([{ address: '192.168.1.21', family: 4 }]);
    await expect(
      resolveAllowedAddresses('other.lan', policy, onAllowlistedAddress),
    ).rejects.toThrow(BaseUrlPrivateAddressError);
    expect(onAllowlistedAddress).toHaveBeenCalledTimes(1);
  });

  it('白名单主机：解析到私网地址也放行；未列出的主机仍拒绝', async () => {
    lookup.mockResolvedValue([{ address: '192.168.1.5', family: 4 }]);
    const policy: BaseUrlPolicy = {
      allowPrivateHosts: false,
      allowedPrivateHosts: new Set(['vllm.lan']),
    };
    await expect(resolveAllowedAddresses('vllm.lan', policy)).resolves.toEqual([
      { address: '192.168.1.5', family: 4 },
    ]);
    await expect(resolveAllowedAddresses('other.lan', policy)).rejects.toThrow(
      BaseUrlPrivateAddressError,
    );
  });

  it('IP 字面量走同步校验，不再做 DNS 查询（允许私网时返回回环）', async () => {
    await expect(
      resolveAllowedAddresses('127.0.0.1', permissive),
    ).resolves.toEqual([{ address: '127.0.0.1', family: 4 }]);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('仅公网策略：回环/私网字面量直接拒绝', async () => {
    await expect(resolveAllowedAddresses('127.0.0.1', strict)).rejects.toThrow(
      BaseUrlPrivateAddressError,
    );
    await expect(resolveAllowedAddresses('10.0.0.1', strict)).rejects.toThrow(
      BaseUrlPrivateAddressError,
    );
    expect(lookup).not.toHaveBeenCalled();
  });

  it('受限 IP 字面量在两种策略下都拒绝', async () => {
    await expect(
      resolveAllowedAddresses('169.254.169.254', permissive),
    ).rejects.toThrow(BaseUrlBlockedError);
    await expect(
      resolveAllowedAddresses('169.254.169.254', strict),
    ).rejects.toThrow(BaseUrlBlockedError);
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe('parsePrivateHostAllowlist', () => {
  it('逗号分隔、去空白、小写、IPv6 规范化为 URL.hostname 同形', () => {
    expect([
      ...parsePrivateHostAllowlist(
        ' VLLM.LAN, 192.168.1.10, [::1] , 0:0:0:0:0:0:0:2, [::ffff:192.168.1.20]',
      ),
    ]).toEqual([
      'vllm.lan',
      '192.168.1.10',
      '::1',
      '::2',
      // WHATWG 把 IPv4 映射地址改写成十六进制，白名单必须存同一形式才能匹配
      '::ffff:c0a8:114',
    ]);
  });

  it('缺失/空串/非字符串返回空集合', () => {
    expect(parsePrivateHostAllowlist(undefined).size).toBe(0);
    expect(parsePrivateHostAllowlist('').size).toBe(0);
    expect(parsePrivateHostAllowlist(42).size).toBe(0);
  });

  it('非法条目直接丢弃（启动期校验之外的兜底）', () => {
    expect([
      ...parsePrivateHostAllowlist(
        'vllm.lan, http://other.lan, vllm.lan:8000, 169.254.169.254',
      ),
    ]).toEqual(['vllm.lan']);
  });
});

describe('isValidAllowlistHost', () => {
  it.each(['vllm.lan', '192.168.1.20', '[::1]', 'vllm2.lan.'])(
    '接受可生效的主机名/IP：%s',
    (entry) => {
      expect(isValidAllowlistHost(entry)).toBe(true);
    },
  );

  it.each([
    'http://vllm.lan',
    'vllm.lan:8000',
    'vllm.lan/path',
    '0.0.0.0',
    '::',
    '169.254.169.254',
    'metadata.google.internal',
  ])('拒绝不可生效的条目：%s', (entry) => {
    expect(isValidAllowlistHost(entry)).toBe(false);
  });
});

describe('isAllowlistedHost', () => {
  it('按 URL 主机名与白名单同一归一化形态匹配', () => {
    const allowlist = parsePrivateHostAllowlist('VLLM.LAN,127.0.0.1');
    expect(isAllowlistedHost('http://vllm.lan.:8000/v1', allowlist)).toBe(true);
    expect(isAllowlistedHost('http://127.0.0.1:11434', allowlist)).toBe(true);
    expect(isAllowlistedHost('http://other.lan', allowlist)).toBe(false);
    expect(isAllowlistedHost('http://vllm.lan', new Set())).toBe(false);
  });

  it('回环写法等价：任一形式在白名单即命中（与守卫放行判据一致）', () => {
    expect(
      isAllowlistedHost('http://localhost:11434', new Set(['127.0.0.1'])),
    ).toBe(true);
    expect(
      isAllowlistedHost('http://127.0.0.1:11434', new Set(['localhost'])),
    ).toBe(true);
    expect(
      isAllowlistedHost('http://app.localhost:11434', new Set(['::1'])),
    ).toBe(true);
    expect(
      isAllowlistedHost('http://[::1]:11434', new Set(['localhost'])),
    ).toBe(true);
  });
});

describe('normalizeAllowlistHost', () => {
  it('与运行期 URL.hostname 同形（IPv6 压缩、尾点、大小写）', () => {
    expect(normalizeAllowlistHost('0:0:0:0:0:0:0:1')).toBe('::1');
    expect(normalizeAllowlistHost('VLLM.LAN.')).toBe('vllm.lan');
    expect(normalizeAllowlistHost('  ')).toBe('');
  });
});
