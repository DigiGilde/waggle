import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import vue from 'eslint-plugin-vue';
import globals from 'globals';
import { globalIgnores } from 'eslint/config';

export default [
  // public/redoc.standalone.js is a vendored third-party build artifact that
  // has to stay byte-for-byte upstream; see frontend/README.md.
  globalIgnores(['dist', 'tests/**/*.mjs', 'public/redoc.standalone.js']),
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...vue.configs['flat/recommended'],
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['src/**/*.{ts,tsx,vue}'],
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: {
        parser: tseslint.parser,
        extraFileExtensions: ['.vue'],
      },
    },
    rules: {
      'vue/multi-word-component-names': 'off',
      // <nldd-*> are Lit web-components; their children use the native
      // HTML5 `slot=` attribute, which Vue otherwise flags as deprecated.
      // ConfirmDialog renders its default slot straight into nldd-modal-dialog
      // and PreviewHeader into nldd-toolbar, so their children are that
      // component's light-DOM children and carry the same native attribute.
      'vue/no-deprecated-slot-attribute': [
        'error',
        { ignoreParents: ['/^nldd-/', 'ConfirmDialog', 'PreviewHeader'] },
      ],
      // Allow _-prefixed args + caught errors; Vue/event handlers often
      // declare them for clarity even when unused.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },
];
