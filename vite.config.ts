import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'src/renderer',
  plugins: [react()],
  server: {
    port: 5180,
    strictPort: false,
    proxy: { '/api': 'http://127.0.0.1:5178' },
  },
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
  },
});
