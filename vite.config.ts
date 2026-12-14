import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // Relative base is required for GitHub Pages project sites.
  base: './',
  server: {
    port: 3100,
  },
})
