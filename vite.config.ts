// Library build: dist/flatmap-chat.js (ES module, Vue external) and dist/style.css
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [vue()],
  build: {
    lib: {
      entry: fileURLToPath(new URL('./src/vue/index.ts', import.meta.url)),
      formats: ['es'],
      fileName: () => 'flatmap-chat.js',
    },
    cssCodeSplit: false,
    rollupOptions: {
      external: ['vue', /^@mlc-ai\/web-llm/],
      output: {
        assetFileNames: (info) => (info.name?.endsWith('.css') ? 'style.css' : 'assets/[name][extname]'),
      },
    },
    sourcemap: true,
  },
});
