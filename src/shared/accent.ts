/**
 * 一本书一种专色。
 *
 * 强调色跟着作品走：书架上五颜六色，写作时正文区永远是黑白。
 * 所以这里只管"哪本书用哪个色"，不管颜色本身——色值在样式表里，
 * 界面与服务端共用这份名单，是为了校验时不至于各认各的。
 */

export const ACCENTS = ['red', 'blue', 'yellow', 'mint', 'purple'] as const;

export type AccentId = (typeof ACCENTS)[number];

export const ACCENT_LABEL: Record<AccentId, string> = {
  red: '朱红',
  blue: '群青',
  yellow: '明黄',
  mint: '薄荷',
  purple: '藤紫',
};

export function isAccent(v: unknown): v is AccentId {
  return typeof v === 'string' && (ACCENTS as readonly string[]).includes(v);
}

/**
 * 这本书用哪个色。
 *
 * 没指定过就按书名算一个（FNV-1a）：同一部作品每次打开都是同一个颜色，
 * 不会刷新一次换一色。存过就以存的为准——用户挑的永远优先于算出来的。
 */
export function accentOf(title: string, accent: string | null | undefined): AccentId {
  if (isAccent(accent)) return accent;
  let h = 2166136261;
  for (const ch of title) {
    h ^= ch.codePointAt(0) ?? 0;
    h = Math.imul(h, 16777619);
  }
  return ACCENTS[Math.abs(h) % ACCENTS.length]!;
}
