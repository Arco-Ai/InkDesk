/**
 * 把 Electron 主进程 + 引擎打成一个文件。
 *
 * 为什么不在 main 里直接指向 .ts：Electron 的主进程是 Node 运行时，
 * 不认识 TypeScript。要么让用户装 tsx，要么提前打包——后者对最终用户更省事，
 * 也让 `npm run app` 只需要一句 esbuild。
 *
 * 为什么是 CJS 不是 ESM：electron 本体是 CJS，ESM 里 `import { app } from 'electron'`
 * 会解析到 npm 包自己的 index.js（那个文件只导出二进制路径），于是报"没有具名导出"。
 * 只有 CJS 的 require('electron') 会被 Electron 内置拦截。后缀写 .cjs，
 * 因为 package.json 是 type: module。
 */
import { build } from 'esbuild';

await build({
  entryPoints: ['src/electron/main.ts'],
  outfile: 'dist/electron/main.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: false,
  // Electron 自己解析 electron；node:sqlite 是内置模块，永远不要打进来
  external: ['electron', 'node:sqlite'],
  logLevel: 'info',
});

console.log('✓ dist/electron/main.cjs');

/**
 * preload 单独打一份：它跑在渲染层那一侧，和主进程是两个世界，
 * 不能跟 main 捆在一个文件里（捆了它也会被主进程的模块污染）。
 */
await build({
  entryPoints: ['src/electron/preload.ts'],
  outfile: 'dist/electron/preload.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: false,
  external: ['electron'],
  logLevel: 'info',
});

console.log('✓ dist/electron/preload.cjs');
