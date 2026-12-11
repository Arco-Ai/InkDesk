import type { IncomingMessage } from 'node:http';

/**
 * 请求守卫：来源校验、请求体类型、默认上锁。
 *
 * 为什么单独一个文件：这三件事都是"每条路由都要过一遍"的横切逻辑。
 * 塞在 app.ts 的分发函数里会让那个函数继续长胖，而且新加路由时最容易漏——
 * 漏一次就是一次越权。
 *
 * 三条规矩：
 * ① 只认本机（Host + Origin）——挡住 DNS 重绑定和"任意网页向本机发请求"
 * ② 有请求体就必须是 JSON——浏览器发跨站"简单请求"只能用表单/纯文本，
 *    逼它必须先过 CORS 预检，而我们从不回 CORS 头，所以直接失败
 * ③ 默认上锁——路由没登记在豁免清单里，就按路径里的资源 id 反查归属作品，
 *    上着锁又没有令牌就 423。新加路由不用记得写 assertUnlocked
 */

export class GuardError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/* ------------------------------ ① 来源 ------------------------------ */

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

/** 来源策略由 app 传入：引擎实际端口，外加开发模式里的 Vite 端口 */
export interface OriginPolicy {
  port: number;
  extraPorts?: readonly number[];
}

/** 去掉端口，IPv6 的 [::1]:5178 也要能认 */
function hostNameOf(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    return end > 0 ? h.slice(1, end) : h;
  }
  const i = h.lastIndexOf(':');
  return i > 0 && /^\d+$/.test(h.slice(i + 1)) ? h.slice(0, i) : h;
}

/**
 * 引擎只监听 127.0.0.1，但这挡不住两件事：
 *
 * - **DNS 重绑定**：evil.com 解析到 127.0.0.1，浏览器以为自己在访问 evil.com，
 *   实际请求打到了本机引擎。Host 头会写着 evil.com —— 这里就把它拦掉。
 * - **任意网页发请求**：你正在浏览的任何一个网页都能 `fetch('http://127.0.0.1:5178/api/…')`。
 *   这类请求带 Origin，而浏览器不允许脚本伪造 Origin —— 校验它就够。
 *
 * 没有 Origin 的请求（curl、同源 GET、非浏览器客户端）放行：
 * 真正的威胁是"网页替你发"，不是"你自己在终端里发"。
 */
export function assertLocalRequest(req: IncomingMessage, policy: OriginPolicy): void {
  const host = String(req.headers.host ?? '');
  if (!host) throw new GuardError(400, '请求缺少 Host');
  if (!LOOPBACK.has(hostNameOf(host))) {
    throw new GuardError(403, `只接受本机访问（Host: ${host}）`);
  }

  const origin = req.headers.origin;
  if (origin === undefined) return;
  const o = String(origin);
  // "null" 来自 file:// 页面和沙箱 iframe：都是不该能碰本机引擎的来源
  if (o === 'null' || o === '') throw new GuardError(403, '跨站请求被拒绝');
  let u: URL;
  try {
    u = new URL(o);
  } catch {
    throw new GuardError(403, `Origin 解析失败：${o}`);
  }
  if (!LOOPBACK.has(u.hostname.toLowerCase())) {
    throw new GuardError(403, `跨站请求被拒绝（Origin: ${o}）`);
  }
  // 端口也是来源的一部分：本机另一个端口上的页面同样能 fetch 到这里。
  // 桌面上只有引擎自己那个端口合法；开发模式额外放行 Vite 的 5180。
  // 协议同理——https://127.0.0.1:5178 与 http://127.0.0.1:5178 不是同一个来源。
  if (u.protocol !== 'http:') {
    throw new GuardError(403, `跨站请求被拒绝（Origin: ${o}）`);
  }
  const port = u.port ? Number(u.port) : 80;
  if (port !== policy.port && !(policy.extraPorts ?? []).includes(port)) {
    throw new GuardError(403, `跨站请求被拒绝（Origin: ${o}）`);
  }
}

/* ------------------------------ ② 请求体 ------------------------------ */

/** 封面是二进制直传，它是全站唯一不是 JSON 的请求体 */
const BINARY_OK = new Set(['image/png', 'image/jpeg', 'image/webp']);
const NO_BODY_METHODS = new Set(['GET', 'HEAD', 'DELETE', 'OPTIONS']);

export function assertBodyType(req: IncomingMessage): void {
  const method = (req.method ?? 'GET').toUpperCase();
  if (NO_BODY_METHODS.has(method)) return;
  const len = Number(req.headers['content-length'] ?? 0);
  const chunked = req.headers['transfer-encoding'] !== undefined;
  if (!chunked && !(len > 0)) return; // 没有请求体，谈不上类型

  const ct = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (ct === 'application/json' || BINARY_OK.has(ct)) return;
  throw new GuardError(415, `只收 JSON 请求体（收到的是 ${ct || '没写 content-type'}）`);
}

/* ------------------------------ ③ 默认上锁 ------------------------------ */

export interface Exempt {
  method?: string;
  pattern: RegExp;
}

/**
 * 豁免清单：这些路由要么与某本书的内容无关，要么**必须在锁着的时候可用**。
 *
 * 判断标准只有一条：**锁保护的是内容，不是书架上的元信息**。
 * 锁着的书仍然要能收藏、改专色、改名、换封面图——这些在书架上本来就看得见，
 * 锁它们只会把书架变成半瘫。反过来，凡是要读/改正文、设定、记忆、存档的，
 * 一律不在清单里，由默认规则兜住。
 */
export const LOCK_EXEMPT: Exempt[] = [
  { pattern: /^\/api\/health$/ },
  { pattern: /^\/api\/bootstrap$/ },
  { method: 'POST', pattern: /^\/api\/projects$/ },
  { method: 'POST', pattern: /^\/api\/projects\/import$/ },
  // 书架元信息：收藏 / 专色 / 改名。锁着也要能用
  { method: 'PATCH', pattern: /^\/api\/projects\/([^/]+)$/ },
  // 锁自己的三条路由当然不能在锁着的时候被锁挡住
  { pattern: /^\/api\/projects\/([^/]+)\/lock$/ },
  { pattern: /^\/api\/projects\/([^/]+)\/unlock$/ },
  // 书架要显示封面上锁的书：<img> 发不了自定义头，这条必须放行
  { method: 'GET', pattern: /^\/api\/projects\/([^/]+)\/cover$/ },
  { pattern: /^\/api\/trash(\/.*)?$/ },
  { pattern: /^\/api\/data-dir(\/.*)?$/ },
  { pattern: /^\/api\/restart$/ },
  { pattern: /^\/api\/storage$/ },
  { pattern: /^\/api\/settings$/ },
  { pattern: /^\/api\/secrets$/ },
  { pattern: /^\/api\/providers(\/.*)?$/ },
  { pattern: /^\/api\/models\/test$/ },
];

export function isExempt(method: string, pathname: string): boolean {
  return LOCK_EXEMPT.some((e) => (e.method === undefined || e.method === method) && e.pattern.test(pathname));
}

/**
 * 路径里可能是资源 id 的段。
 *
 * 不做"哪些词是保留字"的判断：id 都是 UUID，保留字在库里查不到，
 * 让 ownerOf 自己落空就行——多一次主键查询比维护一张保留字表可靠。
 */
export function pathIds(pathname: string): string[] {
  return pathname
    .split('/')
    .filter((s) => s && s !== 'api')
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        // "%E4" 之类的残缺转义：是请求写错了，不是服务器出错
        throw new GuardError(400, '路径里有残缺的转义');
      }
    });
}
