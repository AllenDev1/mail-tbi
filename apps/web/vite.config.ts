import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// DEV_API_PORT from deploy/.env.dev, the file the dev Docker stack reads, so one line there
// moves both the API container and this proxy (useful when :8000 belongs to another project).
function devApiPort(): string {
  try {
    const env = readFileSync(new URL('../../deploy/.env.dev', import.meta.url), 'utf8')
    return env.match(/^\s*DEV_API_PORT\s*=\s*(\d+)\s*$/m)?.[1] ?? '8000'
  } catch {
    return '8000'
  }
}

// In development Vite proxies /api to the API. API_URL, if set, overrides the port above.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5199,
    strictPort: true,
    proxy: {
      '/api': { target: process.env.API_URL ?? `http://127.0.0.1:${devApiPort()}`, changeOrigin: false },
    },
  },
  build: { sourcemap: false },
})
