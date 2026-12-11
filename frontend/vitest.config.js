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
    // Vitest mac dinh 5000ms/test. Cac test form ERP (userEvent cho tung ky tu
    // + render nhieu dong bang) vuot 5s khi ca suite chay song song tren may
    // yeu/CI => timeout gia (flake), khong phai loi nghiep vu. Diem PASS rieng
    // le ~700ms, duoi nguong moi. Chi noi timeout, KHONG bo qua test nao.
    testTimeout: 15000,
  },
});
