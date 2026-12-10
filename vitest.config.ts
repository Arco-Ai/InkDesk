import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    reporters: 'default',
    server: {
      // node:sqlite 是内置模块，Vite 会去掉 node: 前缀去找 npm 包 "sqlite"，
      // 不显式外部化就会报 "Failed to load url sqlite"
      deps: { external: [/^node:/] },
    },
  },
  ssr: { external: ['node:sqlite'] },
});
