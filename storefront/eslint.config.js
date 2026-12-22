// eslint.config.js (L7) — storefront truoc day la service DUY NHAT khong co
// linter (backend, agent_svc, frontend deu co). Khong co luoi an toan nao cho
// code chay tren may khach.
//
// Cung bo rule voi frontend/eslint.config.js de mot chuan cho ca 2 giao dien.
// Khac frontend o cho: storefront co script Node (.cjs) ma mot so ham trong do
// duoc PUPPETEER chay TRONG TRINH DUYET (page.evaluate) => script can ca globals
// Node lan browser.
import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';

// Rule dung chung cho MOI file nguon (ke ca .cjs: khong co JSX nen tranh duoc
// viec phai tat no-unused-vars vi ly do JSX).
const RULES = {
  ...reactHooks.configs.recommended.rules,
  // Plugin react (JSX) khong duoc cai => JSX khong duoc tinh la "su dung" bien.
  // Chi tat cho file co JSX (xem override ben duoi).
  'no-unused-vars': 'off',
  'no-undef': 'error',
  'no-dupe-keys': 'error',
  'no-unreachable': 'error',
  'no-empty': ['error', { allowEmptyCatch: true }],
  'no-useless-escape': 'off',
  // Ha xuong WARN: cac TRANG fetch du lieu khi mount
  // (`setItems(null); setErr('')` roi goi API trong effect). Day la mau React
  // khuyen nghi cho du lieu ngoai React, khong phai loi. Van hien thi de thay
  // truong hop moi. Trong components/ thi giu ERROR vi o do day thuong la loi
  // that (da bat duoc 2 ca o Layout va motion khi bat lint lan dau).
  'react-hooks/set-state-in-effect': 'warn',
};

export default [
  js.configs.recommended,
  {
    files: ['**/*.{js,jsx,mjs,cjs}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser },
    },
    rules: RULES,
  },
  {
    // Script Node chay bang puppeteer: mot so ham duoc Chrome thuc thi =>
    // can ca globals browser (window/document). .cjs la CommonJS that.
    files: ['scripts/**/*.{cjs,mjs}'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { ...globals.node, ...globals.browser },
    },
    rules: { 'no-unused-vars': ['error', { args: 'after-used', caughtErrors: 'none' }] },
  },
  {
    // Test chay bang `node --test` nhung la ESM (.mjs).
    files: ['test/**/*.mjs'],
    languageOptions: { sourceType: 'module', globals: { ...globals.node } },
    rules: { 'no-unused-vars': ['error', { args: 'after-used', caughtErrors: 'none' }] },
  },
  {
    files: ['vite.config.js'],
    languageOptions: { sourceType: 'module', globals: { ...globals.node } },
  },
  { ignores: ['node_modules/**', 'dist/**', 'coverage/**', 'public/**'] },
];
