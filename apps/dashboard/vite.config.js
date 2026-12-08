import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  server: {
    proxy: {
      '/loan': 'http://localhost:5174',
    },
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'StateSync Dashboard Studio',
        short_name: 'StateSync',
        theme_color: '#121a2b',
        background_color: '#f4f6fa',
        display: 'standalone',
      },
      workbox: {
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/loan(\/|$)/],
      },
    }),
  ],
})
