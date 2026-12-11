import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { startApp } from './app.js';
import { resolveDataDir } from './datadir.js';

/**
 * 引擎进程入口。
 *
 * 它不画任何界面：界面是渲染层，Electron 只是把窗口指过来。
 * 这样"命令行跑一遍"和"桌面版跑一遍"是同一条代码路径——
 * 调试界面时不用打包，排查生成问题时不用开窗口。
 *
 * 库在哪由 `datadir.ts` 说了算：环境变量 > 界面改过的指针 > 默认位置。
 * 换位置之后必须重启才生效；命令行形态没有"重启自己"这回事（dev.mjs 会跟着收尸），
 * 所以这里不给 `onRestart`，界面会老实让人手动重启。
 */

const port = Number(process.env.INKDESK_PORT ?? 5178);
const resolved = resolveDataDir();
const dataDir = resolved.dataDir;

// 构建过就直接吃掉 dist/renderer，没构建过就只起 API（开发时界面走 Vite）
const builtRenderer = join(process.cwd(), 'dist', 'renderer');
const staticDir = process.env.INKDESK_STATIC ?? (existsSync(join(builtRenderer, 'index.html')) ? builtRenderer : undefined);

// 只有命令行/开发形态放行 Vite 的 5180；桌面版不传，Origin 端口必须完全一致
startApp({ dataDir, port, staticDir, dataDirInfo: resolved, devVitePort: 5180 })
  .then((app) => {
    console.log(`墨台引擎已启动 http://127.0.0.1:${app.port}`);
    console.log(`数据目录 ${dataDir}${resolved.source === 'pointer' ? '（界面改过位置）' : resolved.source === 'env' ? '（环境变量指定）' : ''}`);
    if (resolved.warning) console.warn(`⚠ ${resolved.warning}`);
    if (!staticDir) console.log('未检测到 dist/renderer，只提供 API；界面请用 npm run dev:web');
    const shutdown = () => {
      app.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  })
  .catch((e) => {
    console.error('启动失败：', e);
    process.exit(1);
  });
