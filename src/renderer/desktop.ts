/**
 * 桌面版才有的那一点能力。
 *
 * 渲染层在浏览器和 Electron 里是同一份代码，绝大多数事都走本地 HTTP；
 * 只有"选一个目录"必须穿过边界（系统对话框在主进程那边）。
 * 桥不存在就是浏览器形态——那就让人把路径粘进来，而不是假装能选。
 */
export interface DesktopBridge {
  isDesktop: boolean;
  pickDir(): Promise<string | null>;
}

declare global {
  interface Window {
    inkdesk?: DesktopBridge;
  }
}

export function isDesktop(): boolean {
  return Boolean(typeof window !== 'undefined' && window.inkdesk?.isDesktop);
}

export async function pickDir(): Promise<string | null> {
  if (!window.inkdesk?.pickDir) return null;
  try {
    return await window.inkdesk.pickDir();
  } catch {
    return null;
  }
}

export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
