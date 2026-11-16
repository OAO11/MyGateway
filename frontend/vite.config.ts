import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { themeColors } from './theme-colors';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  css: { postcss: { plugins: [themeColors()] } },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) {
            return 'react-vendor';
          }
          if (/\/node_modules\/(lucide-react|@radix-ui|class-variance-authority|clsx|tailwind-merge)\//.test(id)) {
            return 'ui-vendor';
          }
        },
      },
    },
  },
});
