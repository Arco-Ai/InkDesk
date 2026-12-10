import { spawn } from 'node:child_process';

/**
 * 开发脚本：引擎 + 界面两条线一起起。
 *
 * 不用 concurrently 之类的包，是因为这里只需要把两个子进程的输出
 * 前缀标好、一起收尸——引一个依赖来做这件事不划算。
 */
const procs = [];
function run(name, cmd, args, color) {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: true });
  const tag = `\x1b[${color}m[${name}]\x1b[0m `;
  const pipe = (stream, out) => {
    let buf = '';
    stream.on('data', (c) => {
      buf += c.toString();
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const l of lines) out.write(tag + l + '\n');
    });
  };
  pipe(p.stdout, process.stdout);
  pipe(p.stderr, process.stderr);
  p.on('exit', (code) => {
    console.log(tag + `退出，code=${code}`);
    shutdown();
  });
  procs.push(p);
  return p;
}

function shutdown() {
  for (const p of procs) {
    if (!p.killed) p.kill();
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

run('engine', 'npx', ['tsx', 'src/server/index.ts'], '36');
run('web', 'npx', ['vite'], '35');
console.log('界面 http://127.0.0.1:5180 · 接口 127.0.0.1:5178');
