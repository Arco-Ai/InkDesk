/**
 * 给某个页面拍一张图（开发期自检用）。
 *
 * 为什么不用 Playwright：这台机器没装，装一次要下 500MB Chromium；
 * 而 Electron 本来就在项目里，`capturePage()` 两行就能出图。
 *
 * 用法：
 *   env -u ELECTRON_RUN_AS_NODE SHOT_URL=<url> SHOT_OUT=<png> \
 *     node_modules/electron/dist/electron.exe scripts/shot.cjs
 *
 * 参数走环境变量而不是 argv：从 Git Bash 传 URL 当参数时，Electron 会因为
 * 参数个数/路径转换直接 exit 127，脚本连第一行都不执行（踩过）。
 *
 * 可选：
 *   SHOT_EVAL  加载完成后在页面里执行的 JS（用来点按钮，验证"点了会怎样"）
 *   SHOT_WAIT  执行完 SHOT_EVAL 再等多少毫秒（默认 800，等网络请求/重绘）
 *   SHOT_W     视口宽（默认 1440）
 */
const { app, BrowserWindow } = require('electron');
const { writeFileSync, appendFileSync } = require('node:fs');
const { join } = require('node:path');

const out = process.env.SHOT_OUT || '';
const url = process.env.SHOT_URL || '';
const evalJs = process.env.SHOT_EVAL || '';
const waitMs = Number(process.env.SHOT_WAIT || 800);
const width = Number(process.env.SHOT_W || 1440);
const logFile = join(__dirname, '..', '.tmp', 'shot.log');

const log = (m) => {
  try {
    appendFileSync(logFile, `${m}\n`);
  } catch {
    /* 日志写不进去不该影响截图 */
  }
};

log(`start url=${url} out=${out}`);

app.whenReady().then(async () => {
  log('ready');
  const win = new BrowserWindow({ width, height: 920, show: false });
  // 页面里的报错要能被看见：截图只能证明"画出来了"，证明不了"没报错"
  win.webContents.on('console-message', (...args) => {
    const msg = args
      .map((a) => (a && typeof a === 'object' ? a.message ?? JSON.stringify(a) : String(a)))
      .filter((s) => s && s !== '[object Object]');
    log(`console: ${msg.join(' | ')}`);
  });
  win.webContents.on('render-process-gone', (_e, d) => log(`render gone: ${JSON.stringify(d)}`));
  await win.loadURL(url);
  log('loaded');

  // 隐藏窗口里 Chromium 会节流渲染：CSS transition 不推进，截图会停在动画起点
  // （表现是"点了按钮但样式像没变"，曾把我骗去追一个不存在的 CSS bug）。
  // 需要看真实终态时把 SHOT_NO_ANIM 打开。
  if (process.env.SHOT_NO_ANIM) {
    await win.webContents.insertCSS('*,*::before,*::after{transition:none!important;animation:none!important}');
  }
  await new Promise((r) => setTimeout(r, 800));

  if (evalJs) {
    try {
      const result = await win.webContents.executeJavaScript(evalJs, true);
      log(`eval ok: ${JSON.stringify(result)}`);
    } catch (e) {
      log(`eval failed: ${e.message}`);
    }
    await new Promise((r) => setTimeout(r, waitMs));
  }

  if (process.env.SHOT_SHOW) {
    // 隐藏窗口的绘制会被节流：DOM 已经更新但画面还停在上一帧，
    // 截图会"看起来没反应"。需要抓真实终态时短暂显示窗口再拍。
    win.showInactive();
    await new Promise((r) => setTimeout(r, 450));
  }

  const img = await win.webContents.capturePage();
  writeFileSync(out, img.toPNG());
  log('written');
  app.quit();
});
