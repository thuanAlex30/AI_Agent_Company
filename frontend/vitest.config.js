import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// ERP frontend automated tests (jsdom). Chay: npm test
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.js'],
    include: ['src/**/*.test.{js,jsx}'],
    css: false,
    restoreMocks: true,
  },
});
