// eslint.config.js - PHASE 5 (CODE-1): frontend truoc day khong co linter.
// JSX + React hooks. Chi bat loi that, khong bat style.
// Luu y: frontend package.json la "type": "module" => dung ESM import.
import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  js.configs.recommended,
  {
    files: ['**/*.{js,jsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser },
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // Khong co plugin react thi JSX khong duoc tinh la "su dung" bien => tat
      // no-unused-vars de tranh bao sai, giu cac rule bug that.
      'no-unused-vars': 'off',
      'no-undef': 'error',
      'no-dupe-keys': 'error',
      'no-unreachable': 'error',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-useless-escape': 'off',
    },
  },
  {
    // Test (vitest): mo rong globals.
    files: ['**/*.test.{js,jsx}', '**/setupTests.{js,jsx}', 'vitest.config.js'],
    languageOptions: { globals: { ...globals.node, ...globals.jest } },
  },
  { ignores: ['node_modules/**', 'dist/**', 'coverage/**', 'public/**'] },
];
