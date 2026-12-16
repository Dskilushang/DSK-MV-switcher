import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  define: {
    __DSK_BUILD_RUN__: JSON.stringify(process.env.GITHUB_RUN_ID || null),
    __DSK_BUILD_COMMIT__: JSON.stringify(process.env.GITHUB_SHA || null)
  },
  server: {
    port: 3000,
    host: true
  }
})
