import { defineConfig } from 'vitest/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jazor } from './src/vite-plugin/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [jazor()],
  resolve: {
    alias: {
      'jazor/runtime': path.resolve(__dirname, 'src/runtime/index.ts'),
      'jazor/compiler': path.resolve(__dirname, 'src/compiler/index.ts'),
    },
  },
  test: {
    environment: 'happy-dom',
    include: ['tests/**/*.test.ts'],
  },
});
