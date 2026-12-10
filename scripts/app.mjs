/**
 * 启动桌面版。
 *
 * 直接用 electron 的二进制，而不是 `electron .` 那条 CLI：
 * 有些环境（WorkBuddy / VS Code 的集成终端、部分 CI）会带着
 * ELECTRON_RUN_AS_NODE=1，Electron 一看这个变量就退化成纯 Node 进程，
 * 于是 `require('electron')` 只拿到一个路径字符串，窗口根本开不出来，
 * 报错还是一片看不懂的 "Cannot read properties of undefined"。
 * 这里显式删掉它。
 *
 * 用法：
 *   node scripts/app.mjs             正常开窗口
 *   node scripts/app.mjs --smoke     开窗 → 自检 → 立刻退出（CI/构建校验用）
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const smoke = process.argv.includes('--smoke');

const electronPath = (await import('electron')).default;

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

let smokeFile = '';
if (smoke) {
  mkdirSync(join(root, '.tmp'), { recursive: true });
  smokeFile = join(root, '.tmp', 'smoke.txt');
  env.INKDESK_SMOKE = smokeFile;
}

const child = spawn(electronPath, ['.'], { cwd: root, stdio: 'inherit', env, windowsHide: false });
child.on('close', (code) => {
  if (!smoke) process.exit(code ?? 0);
  const text = existsSync(smokeFile) ? readFileSync(smokeFile, 'utf8').trim() : '';
  if (text.startsWith('OK')) {
    console.log(`✓ 桌面壳自检通过：${text}`);
    process.exit(0);
  }
  console.error(`✗ 桌面壳自检失败：${text || '没有写出自检文件'}`);
  process.exit(1);
});
