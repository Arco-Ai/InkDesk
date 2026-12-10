import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

/**
 * 作品锁的口令处理。
 *
 * 说清楚它挡的是什么：**这不是加密**。正文仍是 SQLite 里的明文，
 * 把这台机器上的库文件拷走照样能读。锁挡的是「别人坐到你电脑前随手点开」
 * ——所以做的是服务端校验 + 短期令牌，而不是把 hash 发到页面上让前端自己比。
 *
 * scrypt 参数用 Node 默认（N=16384），一次校验约 50ms：
 * 单用户本地应用，这个代价换来的是口令不会被一条彩虹表查穿。
 */

/** 口令下限：4 位。这是界面锁不是网银密码，长了只会让人写在便签上 */
export const MIN_PASSWORD = 4;

export interface LockHash {
  salt: string;
  hash: string;
}

export function makeLockHash(password: string): LockHash {
  if (password.length < MIN_PASSWORD) throw new Error(`口令至少 ${MIN_PASSWORD} 位`);
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 32).toString('hex');
  return { salt, hash };
}

/**
 * 校验。`timingSafeEqual` 而不是 `===`：
 * 字符串相等会在第一个不同的字节上提前返回，理论上能把口令逐字节试出来。
 * 长度不等时必须先返回——timingSafeEqual 遇到长度不同会直接抛异常。
 */
export function verifyLockHash(password: string, lock: LockHash | null): boolean {
  if (!lock) return false;
  const got = scryptSync(password, lock.salt, 32);
  let want: Buffer;
  try {
    want = Buffer.from(lock.hash, 'hex');
  } catch {
    return false;
  }
  if (want.length !== got.length) return false;
  return timingSafeEqual(got, want);
}

/**
 * 校验失败次数。
 *
 * 本地应用防的不是爆破集群，而是「小孩乱按键盘」和「有人顺手试几个常用口令」。
 * 5 次错之后锁 30 秒，够用了；不写入磁盘，重启进程即清零——
 * 真在意安全的人早就把库文件加密了，而不是靠这个计数器。
 */
const MAX_TRIES = 5;
const COOL_MS = 30_000;

interface Attempt {
  fails: number;
  until: number;
}

export class AttemptLimiter {
  private map = new Map<string, Attempt>();

  /** 还要等多少毫秒才能再试；0 表示可以试 */
  waitFor(key: string): number {
    const a = this.map.get(key);
    if (!a) return 0;
    return a.until > Date.now() ? a.until - Date.now() : 0;
  }

  fail(key: string): void {
    const a = this.map.get(key) ?? { fails: 0, until: 0 };
    a.fails += 1;
    if (a.fails >= MAX_TRIES) {
      a.fails = 0;
      a.until = Date.now() + COOL_MS;
    }
    this.map.set(key, a);
  }

  ok(key: string): void {
    this.map.delete(key);
  }
}
