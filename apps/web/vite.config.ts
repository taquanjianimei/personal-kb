import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const backendOrigin = 'http' + '://127.0.0.1:3860';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: backendOrigin,
        changeOrigin: false,
      },
      '/mcp': {
        target: backendOrigin,
        changeOrigin: false,
      },
    },
  },
});
