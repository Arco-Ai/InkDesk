import { describe, expect, it } from 'vitest';
import {
  anchorAfterResize,
  normalizePageSize,
  pageAt,
  pageBounds,
  pageCount,
  pageLabel,
  pageSlice,
  seamFromPreviousPage,
} from '../src/core/paging.js';

const turns = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, text: `第${i}轮` }));

describe('页数计算', () => {
  it('空列表也算 1 页，避免出现「第 1 / 0 页」', () => {
    expect(pageCount(0, 20)).toBe(1);
  });

  it('正好整除不多出一页', () => {
    expect(pageCount(20, 20)).toBe(1);
    expect(pageCount(40, 20)).toBe(2);
  });

  it('多一个就多一页', () => {
    expect(pageCount(21, 20)).toBe(2);
  });

  it('三档各自算', () => {
    expect(pageCount(250, 20)).toBe(13);
    expect(pageCount(250, 50)).toBe(5);
    expect(pageCount(250, 100)).toBe(3);
  });
});

describe('档位归一化', () => {
  it('只认 20 / 50 / 100', () => {
    expect(normalizePageSize(20)).toBe(20);
    expect(normalizePageSize(50)).toBe(50);
    expect(normalizePageSize(100)).toBe(100);
  });

  it('别的值往最近档位靠，不允许任意数字', () => {
    expect(normalizePageSize(37)).toBe(50);
    expect(normalizePageSize(10)).toBe(20);
    expect(normalizePageSize(200)).toBe(100);
    expect(normalizePageSize(NaN)).toBe(20);
  });
});

describe('页范围', () => {
  it('第一页从 0 开始', () => {
    expect(pageBounds(1, 100, 20)).toEqual({ page: 1, start: 0, end: 20, count: 20 });
  });

  it('末页不满时 end 停在总数上', () => {
    expect(pageBounds(5, 90, 20)).toEqual({ page: 5, start: 80, end: 90, count: 10 });
  });

  it('页码越界会被夹回来，不返回空页', () => {
    expect(pageBounds(99, 100, 20).page).toBe(5);
    expect(pageBounds(0, 100, 20).page).toBe(1);
    expect(pageBounds(-3, 100, 20).page).toBe(1);
  });

  it('页内切片', () => {
    expect(pageSlice(turns(45), 2, 20).map((t) => t.id)).toEqual(
      Array.from({ length: 20 }, (_, i) => `t${20 + i}`),
    );
  });
});

describe('某轮在哪一页', () => {
  it('0 起下标算页，1 起页码显示', () => {
    expect(pageAt(0, 20)).toBe(1);
    expect(pageAt(19, 20)).toBe(1);
    expect(pageAt(20, 20)).toBe(2);
    expect(pageAt(105, 50)).toBe(3);
  });

  it('导航文案', () => {
    expect(pageLabel(3, 45, 20)).toBe('‹ 3 / 3 ›');
    expect(pageLabel(1, 0, 20)).toBe('‹ 1 / 1 ›');
  });
});

describe('改档位后锚定阅读位置', () => {
  it('20 → 50 时，原来所在的那一轮仍在视口所在页', () => {
    const ids = turns(120).map((t) => t.id);
    const before = pageAt(43, 20);
    expect(before).toBe(3);

    const after = anchorAfterResize(ids, 't43', 50);
    expect(after.found).toBe(true);
    expect(after.page).toBe(1);
    expect(after.indexInPage).toBe(43);
  });

  it('100 → 20 时页内下标变了，但轮次不变', () => {
    const ids = turns(200).map((t) => t.id);
    expect(anchorAfterResize(ids, 't150', 100)).toEqual({ page: 2, indexInPage: 50, found: true });
    expect(anchorAfterResize(ids, 't150', 20)).toEqual({ page: 8, indexInPage: 10, found: true });
  });

  it('锚点找不到就回第一页，不抛错', () => {
    expect(anchorAfterResize(turns(30).map((t) => t.id), 'gone', 20)).toEqual({
      page: 1,
      indexInPage: 0,
      found: false,
    });
    expect(anchorAfterResize([], null, 20).found).toBe(false);
  });
});

describe('页首承接段', () => {
  it('第一页没有承接段', () => {
    expect(seamFromPreviousPage(turns(45), 1, 20)).toBeNull();
  });

  it('第二页接上一页最后一段', () => {
    expect(seamFromPreviousPage(turns(45), 2, 20)).toBe('第19轮');
  });

  it('太长就截尾，只留最后 120 字', () => {
    const items = turns(21);
    items[19] = { id: 't19', text: '雨'.repeat(500) };
    const seam = seamFromPreviousPage(items, 2, 20);
    expect(Array.from(seam!).length).toBe(120);
  });
});
