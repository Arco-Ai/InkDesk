import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startApp } from '../server/app.js';
import { resolveDataDir } from '../server/datadir.js';

/**
 * Electron 外壳。
 *
 * 它只做三件事：起引擎、开一个窗口指向它、把外链交给系统浏览器。
 * 界面一行业务代码都不在这里——同一份渲染层的两个壳：
 * 浏览器里跑是开发模式，这个窗口里跑是桌面版。
 *
 * 端口默认交给系统分配（port 0）：桌面版和开发服务器（5178）同时开着也不撞车。
 * 需要固定端口时用 INKDESK_PORT 覆盖。
 */
const PORT = Number(process.env.INKDESK_PORT ?? 0);

/**
 * 库的位置必须钉死成 ASCII 路径。
 *
 * 打包后 productName 是「墨台」，Electron 会默认把 userData 指到 `%APPDATA%\墨台`——
 * 中文路径 + Chromium 的缓存目录，是一类经典的疑难杂症来源；而且开发版（inkdesk）
 * 和打包版（墨台）会变成两个互不相通的库，同一个"我的作品"找不到自己。
 * 钉成 InkDesk 之后，两种形态共用一本书架。
 *
 * 钉死的只是**这个外壳自己的目录**（缓存、窗口状态）。作品库本身可以搬：
 * 界面上改过位置之后，库里那根指针（`data-dir.json`）就摆在这里，下次启动照着走。
 */
app.setPath('userData', join(app.getPath('appData'), 'InkDesk'));

/**
 * 自检开关。Windows 的 GUI 子系统程序没有 stdout，日志写在控制台里谁也看不见，
 * 所以把结果落到 INKDESK_SMOKE 指向的文件——`npm run smoke` 就是这么验的。
 */
const SMOKE = process.env.INKDESK_SMOKE || '';
function smoke(text: string) {
  if (!SMOKE) return;
  try {
    writeFileSync(SMOKE, text, 'utf8');
  } catch {
    /* 自检文件写不进去也不该影响启动 */
  }
}

/**
 * 密钥交给系统的钥匙串。
 *
 * 引擎是**在这个进程里**起的（不是子进程），所以 safeStorage 直接可用：
 * Windows 上是 DPAPI，密文绑定"当前用户 + 这台机器"——拷走 secrets.json
 * 到别的机器上解不开，别的用户登录也解不开。
 *
 * `available()` 每次都现问：它可能在运行时变化（比如系统钥匙串被锁）。
 * 解不开就不写加密文件，退回明文——宁可弱一点，也不能把 Key 弄丢。
 */
const secretCodec = {
  available: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plain: string) => safeStorage.encryptString(plain).toString('base64'),
  decrypt: (cipher: string) => safeStorage.decryptString(Buffer.from(cipher, 'base64')),
};

async function main() {
  const staticDir = join(app.getAppPath(), 'dist', 'renderer');
  const preload = join(app.getAppPath(), 'dist', 'electron', 'preload.cjs');
  const resolved = resolveDataDir();
  const engine = await startApp({
    dataDir: resolved.dataDir,
    port: PORT,
    staticDir: existsSync(join(staticDir, 'index.html')) ? staticDir : undefined,
    dataDirInfo: resolved,
    secretCodec,
    /** 换完位置点"立即重启"：桌面版是唯一能自己重来的形态 */
    onRestart: () => {
      app.relaunch();
      app.quit();
    },
  });

  /**
   * 选目录。渲染层没有 Node，拿不到系统对话框——只有这一件事需要穿过边界，
   * 所以给它一个最小 preload，而不是把 nodeIntegration 打开。
   */
  ipcMain.handle('inkdesk:pick-dir', async () => {
    const r = await dialog.showOpenDialog({
      title: '选择作品库的位置',
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: '选这里',
    });
    return r.canceled ? null : (r.filePaths[0] ?? null);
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
      // 渲染层不需要 Node：它只跟本地 HTTP 说话；选目录这一个能力走 preload
      nodeIntegration: false,
      contextIsolation: true,
      preload: existsSync(preload) ? preload : undefined,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('did-fail-load', (_e, code, desc) => {
    smoke(`FAIL did-fail-load ${code} ${desc}`);
  });
  win.webContents.on('did-finish-load', () => {
    // 自检时顺手确认桥真的通了：选目录按钮只在桌面版里出现。
    // 一次写完一行——smoke() 是覆盖写，分两次写后一条会把前一条盖掉。
    void win.webContents
      .executeJavaScript('Boolean(window.inkdesk && window.inkdesk.isDesktop)')
      .then((ok) => smoke(`OK port=${engine.port} title=${win.webContents.getTitle()} bridge=${ok}`))
      .catch((e) => smoke(`FAIL bridge ${(e as Error).message}`));
    if (SMOKE) setTimeout(() => app.quit(), 500);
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
  smoke(`FAIL ${(e as Error).message}`);
  console.error('启动失败', e);
  app.quit();
});
