import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

// A browser that refuses site storage throws from window.localStorage itself, so
// only utils/storage.ts, which never throws, may reach it.
const STORAGE = ['localStorage', 'sessionStorage']
const STORAGE_MESSAGE = 'Use utils/storage.ts: a browser that refuses site storage throws here.'
const storageGlobals = STORAGE.map(name => ({ name, message: STORAGE_MESSAGE }))
const storageProperties = STORAGE.map(property => ({ property, message: STORAGE_MESSAGE }))

// Past its limit a browser refuses a history call (Safari's is 100 in 10 s) by throwing, and React
// Router's replace lets that through where its push catches it, so only utils/historyEntry.ts,
// which catches it, writes history or asks the router to replace. A `replace` that is literally
// false stays allowed.
const HISTORY_MESSAGE = 'Write history through utils/historyEntry.ts: a browser past its history-call limit throws here.'
const REPLACE_MESSAGE = 'Replace through replaceRoute (utils/historyEntry.ts) or <ReplaceRoute>: React Router lets a refused replace throw.'
const HISTORY_FILES = ['src/utils/historyEntry.ts', 'src/utils/historyEntry.test.ts']
const historyProperties = ['pushState', 'replaceState'].map(property => ({ property, message: HISTORY_MESSAGE }))
// The SDK and every decision about what it reports stay in src/sentry.ts: a value import anywhere
// else would pull SDK code into a build with no DSN. Type-only imports add nothing to a build.
const SENTRY_MESSAGE = 'Report errors through src/sentry.ts: a value import here puts the Sentry SDK into every build.'
const routerReplace = [
  { selector: "ObjectExpression > Property:matches([key.name='replace'], [key.value='replace']):not([value.raw='false'])", message: REPLACE_MESSAGE },
  { selector: "JSXAttribute[name.name='replace']:not([value.expression.raw='false'])", message: REPLACE_MESSAGE },
]

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommendedTypeChecked,
      reactHooks.configs['recommended-latest'],
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      ecmaVersion: 2020,
      globals: globals.browser,
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    ignores: ['src/utils/storage.ts', ...HISTORY_FILES],
    rules: {
      'no-restricted-globals': ['error', ...storageGlobals],
      'no-restricted-properties': ['error', ...storageProperties, ...historyProperties],
      'no-restricted-syntax': ['error', ...routerReplace],
    },
  },
  // A later block's rule replaces an earlier one's, so each of these keeps the other's list.
  {
    files: HISTORY_FILES,
    rules: {
      'no-restricted-globals': ['error', ...storageGlobals],
      'no-restricted-properties': ['error', ...storageProperties],
    },
  },
  {
    files: ['src/utils/storage.ts'],
    rules: {
      'no-restricted-properties': ['error', ...historyProperties],
      'no-restricted-syntax': ['error', ...routerReplace],
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    ignores: ['src/sentry.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', {
        patterns: [{ group: ['@sentry/*'], allowTypeImports: true, message: SENTRY_MESSAGE }],
      }],
    },
  },
])
