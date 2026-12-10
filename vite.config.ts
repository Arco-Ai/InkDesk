import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'src/renderer',
  plugins: [react()],
  server: {
    port: 5180,
    strictPort: false,
    // 前缀必须带尾斜杠：只写 '/api' 会把本地的 /api.ts 模块请求也代理给引擎，
    // 引擎回一张 index.html，浏览器按 MIME 直接拒载，表现为"整页空白且不报错"。
    proxy: { '/api/': 'http://127.0.0.1:5178' },
  },
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
  },
});
