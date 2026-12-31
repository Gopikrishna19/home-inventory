import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [svelte()],
  server: {
    proxy: {
      // Passkeys are checked against the host the browser used, so pass it through.
      '/api': { target: 'http://localhost:3000', changeOrigin: false },
    },
  },
})
