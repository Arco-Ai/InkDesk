import { DEFAULT_PAGE_SIZE, PAGE_SIZES, type PageSize } from '../shared/constants.js';

export interface PageBounds {
  /** 1 起的页码 */
  page: number;
  /** 0 起的起始下标（含） */
  start: number;
  /** 0 起的结束下标（不含） */
  end: number;
  count: number;
}

/**
 * 档位归一化。只接受 20 / 50 / 100，别的值往最近的档位靠。
 *
 * 不做"任意数字"是故意的：档位是节奏旋钮，不是输入框。给任意数字，
 * 用户会填 37，然后一页 37 个气泡既不是逐段读也不是整章读。
 */
export function normalizePageSize(n: number): PageSize {
  if (!Number.isFinite(n)) return DEFAULT_PAGE_SIZE;
  if ((PAGE_SIZES as readonly number[]).includes(n)) return n as PageSize;
  if (n <= 35) return 20;
  if (n <= 75) return 50;
  return 100;
}

/** 总数 → 页数。空列表也算 1 页，否则界面会出现「第 1 / 0 页」 */
export function pageCount(total: number, size: PageSize = DEFAULT_PAGE_SIZE): number {
  const t = Math.max(0, Math.floor(total));
  return Math.max(1, Math.ceil(t / normalizePageSize(size)));
}

/** 0 起下标 → 0 起页下标 */
export function pageIndexAt(turnIndex: number, size: PageSize = DEFAULT_PAGE_SIZE): number {
  return Math.floor(Math.max(0, turnIndex) / normalizePageSize(size));
}

/** 0 起下标 → 1 起页码（界面显示用） */
export function pageAt(turnIndex: number, size: PageSize = DEFAULT_PAGE_SIZE): number {
  return pageIndexAt(turnIndex, size) + 1;
}

/**
 * 这一页的范围。
 *
 * 页码永远是算出来的，数据库里不存 pageIndex——重跑、删除、插入
 * 都不会让页码错乱。这条是 §1.4 的硬约束。
 */
export function pageBounds(
  page: number,
  total: number,
  size: PageSize = DEFAULT_PAGE_SIZE,
): PageBounds {
  const s = normalizePageSize(size);
  const t = Math.max(0, Math.floor(total));
  const pages = pageCount(t, s);
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const start = (p - 1) * s;
  const end = Math.min(t, start + s);
  return { page: p, start, end, count: Math.max(0, end - start) };
}

/** 切出某一页 */
export function pageSlice<T>(items: T[], page: number, size: PageSize = DEFAULT_PAGE_SIZE): T[] {
  const b = pageBounds(page, items.length, size);
  return items.slice(b.start, b.end);
}

/**
 * 改档位后的视口锚定。
 *
 * 20 → 50 时当前页会合并后面两页。如果不锚定，用户正读到一半，
 * 内容忽然换了一批，等于被踢出阅读位置。所以要记住"视口顶部那一轮"，
 * 重排后回到它所在的页与页内下标。
 */
export function anchorAfterResize(
  turnIds: string[],
  anchorTurnId: string | null,
  size: PageSize,
): { page: number; indexInPage: number; found: boolean } {
  if (!anchorTurnId) return { page: 1, indexInPage: 0, found: false };
  const i = turnIds.indexOf(anchorTurnId);
  if (i < 0) return { page: 1, indexInPage: 0, found: false };
  const s = normalizePageSize(size);
  return { page: pageIndexAt(i, s) + 1, indexInPage: i % s, found: true };
}

/** 一页的导航文案：`‹ 3 / 12 ›` */
export function pageLabel(page: number, total: number, size: PageSize = DEFAULT_PAGE_SIZE): string {
  return `‹ ${Math.min(Math.max(1, page), pageCount(total, size))} / ${pageCount(total, size)} ›`;
}

/**
 * 页首承接段：上一页最后一个气泡的末段，浅灰只读。
 *
 * 没有它，翻页就等于失忆——写作时最需要看的就是"上一段结尾是什么"。
 */
export function seamFromPreviousPage<T extends { text: string }>(
  items: T[],
  page: number,
  size: PageSize = DEFAULT_PAGE_SIZE,
  maxChars = 120,
): string | null {
  const b = pageBounds(page, items.length, size);
  if (b.start <= 0) return null;
  const prev = items[b.start - 1];
  if (!prev) return null;
  const chars = Array.from(prev.text);
  return chars.length <= maxChars ? prev.text : chars.slice(-maxChars).join('');
}
