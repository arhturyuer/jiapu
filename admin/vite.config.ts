import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  base: process.env.VITE_OPS_FUNCTION === 'youpuOpsApiTest' ? '/youpu-test/' : '/',
  build: {
    target: 'es2020',
    sourcemap: false,
    outDir: 'dist',
    chunkSizeWarningLimit: 900
  }
});
