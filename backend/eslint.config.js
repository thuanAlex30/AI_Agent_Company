// eslint.config.js - PHASE 5 (CODE-1): repo truoc day KHONG co linter nao.
// Flat config (ESLint 9). Muc tieu: bat loi THAT (bien khong dung, require
// thieu, promise quen await o cho nguy hiem), khong phai dep style.
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: {
      // Code da co nhieu catch (e) { } chi de bo qua -> khong bat loi nay.
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_' }],
      'no-undef': 'error',
      // Cac rule sau bat bug that su trong code bat dong bo.
      'no-dupe-keys': 'error',
      'no-unreachable': 'error',
      'require-atomic-updates': 'off',
      // Template string dung value khong ton tai -> da bi no-undef bat.
      'no-empty': ['error', { allowEmptyCatch: true }],
      // Escape thua trong character class (vd [\.\-()]) la VO HAI va giu cho regex
      // de doc (ro rang day la dau cham, khong phai wildcard). Khong phai bug.
      'no-useless-escape': 'off',
      'no-control-regex': 'off',
      'no-misleading-character-class': 'off',
    },
  },
  {
    // Test dung node:test + assert, va mot so file la script CLI.
    // no-unused-vars tat o test: destructuring `const { get, run } = db` de lay
    // dung 1 ham la binh thuong, khong phai bug.
    files: ['tests/**/*.{js,cjs}', 'scripts/**/*.{js,cjs}'],
    languageOptions: { globals: { ...globals.node, ...globals.mocha } },
    rules: {
      'no-unused-vars': 'off',
      // Script chan doan/verify thuong check regex co nhieu khoang trang (vd so
      // sanh dinh dang SQL) -> khong phai loi.
      'no-regex-spaces': 'off',
      // Script chan doan bo qua loi co chu dich: try { ... } catch {}
      'no-empty': 'off',
    },
  },
  {
    ignores: ['node_modules/**', 'logs/**', 'coverage/**'],
  },
];
