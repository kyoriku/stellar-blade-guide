import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { NO_RELEASE_WARNING, sentryBuild } from './src/utils/sentryBuild.ts'

// The SDK reads its release from this tag, so only index.html changes per commit, never the bundle's name.
function releaseMetaTag(release: string): Plugin {
  return {
    name: 'sentry-release-meta',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { name: 'sentry-release', content: release }, injectTo: 'head' }],
  }
}

export default defineConfig(({ command, mode }) => {
  // The DSN as Vite will inline it, .env files included; the other inputs only from the environment.
  const env = command === 'build'
    ? { ...process.env, VITE_SENTRY_DSN: loadEnv(mode, process.cwd(), 'VITE_').VITE_SENTRY_DSN }
    : {}
  const sentry = sentryBuild(env, command, mode)
  if (sentry.kind !== 'off' && sentry.release === undefined) console.warn(NO_RELEASE_WARNING)
  return {
    plugins: [
      react(),
      tailwindcss(),
      sentry.kind !== 'off' && sentry.release ? releaseMetaTag(sentry.release) : null,
    ],
    // Leaves the SDK's debug logging out of a reporting build.
    define: sentry.kind === 'off' ? undefined : { __SENTRY_DEBUG__: 'false' },
    server: {
      port: 3000,
      open: true,
      proxy: {
        '/api': {
          target: 'http://localhost:8000',
          changeOrigin: true,
          secure: false,
        },
      },
    },
  }
})
