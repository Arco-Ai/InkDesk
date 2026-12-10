import { app, BrowserWindow, shell } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { startApp } from '../server/app.js';

/**
 * Electron 外壳。
 *
 * 它只做三件事：起引擎、开一个窗口指向它、把外链交给系统浏览器。
 * 界面一行业务代码都不在这里——同一份渲染层的两个壳：
 * 浏览器里跑是开发模式，这个窗口里跑是桌面版。
 */
const PORT = 5178;

async function main() {
  const staticDir = join(app.getAppPath(), 'dist', 'renderer');
  const engine = await startApp({
    dataDir: app.getPath('userData'),
    port: PORT,
    staticDir: existsSync(join(staticDir, 'index.html')) ? staticDir : undefined,
  });

  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 640,
    backgroundColor: '#faf7f1',
    title: '墨台 InkDesk',
    autoHideMenuBar: true,
    webPreferences: {
      // 渲染层不需要 Node，也不需要 preload：它只跟本地 HTTP 说话
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  await win.loadURL(`http://127.0.0.1:${engine.port}/`);

  app.on('before-quit', () => {
    engine.close();
  });
  app.on('window-all-closed', () => {
    app.quit();
  });
}

app.whenReady().then(main).catch((e) => {
  console.error('启动失败', e);
  app.quit();
});
