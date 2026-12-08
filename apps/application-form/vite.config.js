import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: '/loan/',
  server: {
    port: 5174,
    strictPort: true,
  },
  plugins: [react()],
})
