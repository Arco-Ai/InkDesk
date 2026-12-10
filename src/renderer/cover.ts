/**
 * 程序化封面。
 *
 * 为什么不用模型生成：一张封面要走一次出图请求，慢、要钱、离线就没了，
 * 而且失败率不低。这里用 canvas 画——渐变 + 光斑 + 颗粒 + 竖排书名，
 * 三四十毫秒出图，同一本书按标题做种子，所以每次"重新生成"是同一套风格里换一张，
 * 不是随机漂移。想换成自己的图，走上传那条路。
 */

interface Palette {
  name: string;
  /** 上浅下深，两段渐变 */
  top: string;
  bottom: string;
  /** 光斑色 */
  glow: string;
  /** 书名字色 */
  ink: string;
  /** 装饰线色 */
  line: string;
}

const PALETTES: Palette[] = [
  { name: '夜雨', top: '#2a3b44', bottom: '#0e161a', glow: 'rgba(206, 231, 227, 0.20)', ink: '#f2efe6', line: 'rgba(206, 231, 227, 0.30)' },
  { name: '旧纸', top: '#8a6b45', bottom: '#3b2a19', glow: 'rgba(255, 236, 200, 0.22)', ink: '#fbf5e6', line: 'rgba(255, 236, 200, 0.34)' },
  { name: '青岚', top: '#3a5a52', bottom: '#152420', glow: 'rgba(200, 232, 214, 0.20)', ink: '#f0f4e9', line: 'rgba(200, 232, 214, 0.30)' },
  { name: '铁灰', top: '#4d535c', bottom: '#1c2025', glow: 'rgba(226, 232, 240, 0.16)', ink: '#f4f2ec', line: 'rgba(226, 232, 240, 0.26)' },
  { name: '赭石', top: '#8f4c36', bottom: '#43201a', glow: 'rgba(255, 214, 190, 0.20)', ink: '#fbf0e4', line: 'rgba(255, 214, 190, 0.30)' },
  { name: '墨兰', top: '#3e3e62', bottom: '#181828', glow: 'rgba(214, 214, 255, 0.18)', ink: '#f1f0ff', line: 'rgba(214, 214, 255, 0.28)' },
  { name: '苔绿', top: '#4d5e3d', bottom: '#1f2918', glow: 'rgba(222, 240, 200, 0.18)', ink: '#f4f7e9', line: 'rgba(222, 240, 200, 0.28)' },
  { name: '昏黄', top: '#a87b45', bottom: '#46301c', glow: 'rgba(255, 228, 178, 0.24)', ink: '#fff9ec', line: 'rgba(255, 228, 178, 0.34)' },
];

/** 同一个标题拿同一个数：这样同一本书的封面风格稳定，只有"换一张"才变 */
function seedOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rng(seed: number): () => number {
  let s = seed || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

export interface CoverOptions {
  title: string;
  /** 换一张时传新值，风格在调色板里轮换 */
  variant?: number;
}

const W = 480;
const H = 680;

/** 画一张封面，返回 PNG Blob（直接能 POST 给引擎） */
export async function makeCover(opts: CoverOptions): Promise<Blob> {
  const title = (opts.title || '无题').replace(/[《》]/g, '');
  const base = seedOf(title) + (opts.variant ?? 0) * 7919;
  const rand = rng(base);
  const pal = PALETTES[Math.floor(rand() * PALETTES.length)];

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('画布不可用');

  // 底：竖向渐变
  const grad = ctx.createLinearGradient(0, 0, W * 0.35, H);
  grad.addColorStop(0, pal.top);
  grad.addColorStop(1, pal.bottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // 光斑：位置随机但偏移要可控，永远偏上，像光源在书脊那一侧
  const gx = W * (0.18 + rand() * 0.64);
  const gy = H * (0.10 + rand() * 0.34);
  const gr = ctx.createRadialGradient(gx, gy, 0, gx, gy, W * (0.55 + rand() * 0.3));
  gr.addColorStop(0, pal.glow);
  gr.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gr;
  ctx.fillRect(0, 0, W, H);

  // 几道极淡的横线，给平涂的渐变一点"印刷"的质地
  ctx.strokeStyle = pal.line;
  ctx.lineWidth = 1;
  const lines = 2 + Math.floor(rand() * 3);
  for (let i = 0; i < lines; i++) {
    const y = H * (0.55 + rand() * 0.4);
    ctx.globalAlpha = 0.16 + rand() * 0.18;
    ctx.beginPath();
    ctx.moveTo(W * (0.06 + rand() * 0.12), y);
    ctx.lineTo(W * (0.6 + rand() * 0.34), y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // 颗粒：4000 个点，比噪点滤镜便宜，也不会在不同显卡上色差
  for (let i = 0; i < 4200; i++) {
    const a = rand() * 0.05;
    ctx.fillStyle = rand() > 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
    ctx.fillRect(rand() * W, rand() * H, 1.4, 1.4);
  }

  // 内框
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1;
  ctx.strokeRect(18.5, 18.5, W - 37, H - 37);

  // 竖排书名：从右往左，一列放不下就换列（书名长的书不会挤成一团）
  const chars = Array.from(title).slice(0, 24);
  const size = chars.length > 12 ? 36 : chars.length > 6 ? 46 : 54;
  const lh = size * 1.14;
  const perCol = Math.floor((H * 0.56) / lh);
  ctx.font = `500 ${size}px "Songti SC", "SimSun", "STSong", serif`;
  ctx.fillStyle = pal.ink;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = 6;
  const startY = H * 0.15;
  chars.forEach((ch, i) => {
    const col = Math.floor(i / perCol);
    const row = i % perCol;
    ctx.fillText(ch, W - 78 - col * lh, startY + row * lh + lh / 2);
  });
  ctx.shadowBlur = 0;

  // 书名左侧一道细线：有了它，竖排字才不像随手贴上去的
  const cols = Math.ceil(chars.length / perCol);
  ctx.strokeStyle = pal.line;
  ctx.globalAlpha = 0.5;
  ctx.beginPath();
  ctx.moveTo(W - 78 - (cols - 1) * lh - lh * 0.86, startY + lh * 0.1);
  ctx.lineTo(W - 78 - (cols - 1) * lh - lh * 0.86, Math.min(H * 0.72, startY + Math.min(perCol, chars.length) * lh));
  ctx.stroke();
  ctx.globalAlpha = 1;

  // 印章：右下角一方小印，给平涂的封面一点"人手做的"证据。
  // 不写字号小的说明文字——缩到卡片尺寸就是一道灰线，读不出内容只觉得脏。
  const seal = 42;
  const sx = W * 0.13;
  const sy = H * 0.76;
  ctx.save();
  ctx.translate(sx, sy);
  ctx.rotate((-2 * Math.PI) / 180);
  ctx.fillStyle = 'rgba(150, 48, 36, 0.92)';
  ctx.fillRect(0, 0, seal, seal);
  ctx.strokeStyle = 'rgba(255, 240, 230, 0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(3.5, 3.5, seal - 7, seal - 7);
  ctx.fillStyle = 'rgba(255, 244, 236, 0.94)';
  ctx.font = `500 ${seal * 0.62}px "Songti SC", "SimSun", "STSong", serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(chars[0] ?? '墨', seal / 2, seal / 2 + 1);
  ctx.restore();

  return new Promise<Blob>((ok, bad) => {
    canvas.toBlob((b) => (b ? ok(b) : bad(new Error('封面导出失败'))), 'image/png');
  });
}

/** 卡片没有真封面时用的渐变色：按标题取，稳定不闪 */
export function coverGradient(title: string): string {
  const rand = rng(seedOf(title.replace(/[《》]/g, '') || '无题'));
  const pal = PALETTES[Math.floor(rand() * PALETTES.length)];
  return `linear-gradient(150deg, ${pal.top} 0%, ${pal.bottom} 100%)`;
}

/**
 * 上传前缩放。
 *
 * 手机拍的照片动辄 4000px / 6MB，封面显示宽度不到 300px。
 * 不缩直接存，磁盘和内存都白烧，而且上传一次要等好几秒。
 * 裁切交给 CSS 的 object-fit: cover，这里只管尺寸。
 */
export async function shrinkImage(file: File, maxW = 640): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const ratio = Math.min(1, maxW / bitmap.width);
  const w = Math.max(1, Math.round(bitmap.width * ratio));
  const h = Math.max(1, Math.round(bitmap.height * ratio));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('画布不可用');
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();

  // 转成 jpeg：png 截图动辄 2MB，封面不需要无损
  return new Promise<Blob>((ok, bad) => {
    canvas.toBlob(
      (b) => (b ? ok(b) : bad(new Error('压缩失败'))),
      'image/jpeg',
      0.9,
    );
  });
}
