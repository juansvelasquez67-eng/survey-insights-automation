// ESLint flat config. Names in src/ are checked by `npm run typecheck` (tsc with
// @types/google-apps-script), which knows the Apps Script globals and that
// Code.js and Logic.js share one global scope, so no-undef is off there.
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  js.configs.recommended,
  {
    files: ['src/**/*.js'],
    languageOptions: { ecmaVersion: 2019, sourceType: 'script' },
    rules: {
      'no-undef': 'off',
      // top-level functions are entry points or used from the other file
      'no-unused-vars': ['error', { vars: 'local' }],
    },
  },
  {
    files: ['tests/**/*.js', 'tools/**/*.js', 'scripts/**/*.js', 'eslint.config.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'commonjs', globals: globals.node },
  },
];
