import path from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

const jsdomTests = [
  'src/app/layouts/__tests__/WorkbenchIsland.test.tsx',
  'src/features/flow/ui/__tests__/flow-fold.test.tsx',
  'src/features/agent-workspace/composer/__tests__/AgentComposer.inputHistory.test.tsx',
  'src/features/agent-workspace/composer/__tests__/AgentComposer.editorIdentity.test.tsx',
  'src/features/agent-workspace/state/__tests__/useSessionLifecycle.test.tsx',
]
const nodeTests = ['src/features/agent-workspace/__tests__/newSessionAssets.test.ts']

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'happy-dom',
          environment: 'happy-dom',
          exclude: [...configDefaults.exclude, ...jsdomTests, ...nodeTests],
        },
      },
      { extends: true, test: { name: 'jsdom', environment: 'jsdom', include: jsdomTests } },
      { extends: true, test: { name: 'node', environment: 'node', include: nodeTests } },
    ],
    testTimeout: 15_000,
    setupFiles: ['./src/test/setup.ts'],
    globals: true,
    css: true,
    deps: {
      optimizer: {
        web: {
          include: ['@headlessui/react'],
        },
      },
    },
  },
})
