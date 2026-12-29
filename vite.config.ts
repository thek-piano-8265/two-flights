import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// Amplify injects these two at build time and in the local stack. The key is publishable.
export default defineConfig({
  plugins: [react()],
  define: {
    __BACKEND_URL__: JSON.stringify(process.env.AMPLIFY_BACKEND_URL ?? ''),
    __BACKEND_KEY__: JSON.stringify(process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY ?? ''),
  },
  build: { target: 'es2022' },
  // The database tests talk to a real Postgres in a container, so a busy laptop needs the slack.
  test: { testTimeout: 60_000, hookTimeout: 60_000 },
})
