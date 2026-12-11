import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// In development the API runs on :8000 (cd backend && go run ./cmd/api); Vite proxies /api to it.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5199,
    strictPort: true,
    proxy: {
      '/api': { target: process.env.API_URL ?? 'http://127.0.0.1:8000', changeOrigin: false },
    },
  },
  build: { sourcemap: false },
})
