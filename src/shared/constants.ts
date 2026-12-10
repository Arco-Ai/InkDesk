/** 质量最稳的单次输出区间：超过 2500 字开始虎头蛇尾 */
export const PER_CALL_WORDS = 1800;

/** 单次生成的自动分段上限，防止用户填了 30000 字把账跑爆 */
export const MAX_CALLS = 8;

/** 分段接缝带上的尾段字数 */
export const TAIL_CHARS = 200;

/** 分页档位：每页多少个气泡 */
export const PAGE_SIZES = [20, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const DEFAULT_PAGE_SIZE: PageSize = 20;

/** 目标字数默认值与允许区间 */
export const DEFAULT_TARGET_WORDS = 5000;
export const MIN_TARGET_WORDS = 500;
export const MAX_TARGET_WORDS = 30000;

/** 估算口径：1 token ≈ 1.6 个汉字 */
export const CHARS_PER_TOKEN = 1.6;

/** 输出预留的余量系数：模型常写不到目标字数，你不留余量就会频繁触到截断 */
export const OUTPUT_RESERVE_RATIO = 1.12;

/** 默认上下文窗口（长气泡要求 ≥32k，推荐 64k） */
export const DEFAULT_CONTEXT_WINDOW = 32_000;

/** 判定"模型在复述你"的相似度阈值 */
export const RESTATE_THRESHOLD = 0.7;

/**
 * 判定"这一句和上一句是同一句"的相似度阈值（双字组 Dice 系数）。
 *
 * 0.72 是实测出来的：把「淌下来」改成「淌了下来」这种一字之差，
 * 双字组会掉到 0.76；定 0.8 会漏掉大量真正的重复。定低了会误删正常
 * 承接，所以被丢掉的句子必须回传给界面，允许一键恢复。
 */
export const PARAPHRASE_THRESHOLD = 0.72;

/** 接缝重合判定的最小字数：太短会误伤正常重复用词 */
export const OVERLAP_MIN_CHARS = 12;
