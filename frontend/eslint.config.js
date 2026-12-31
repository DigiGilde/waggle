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
      // They move text onto a line of its own, and Vue keeps that whitespace
      // as a space in the text. This codebase writes `>{{ author }}</span>`
      // on purpose to keep it out.
      'vue/singleline-html-element-content-newline': 'off',
      'vue/multiline-html-element-content-newline': 'off',
      // Props are type-declared: `foo?: T` already says "may be undefined", and
      // Vue leaves an absent prop undefined. The rule only accepts an explicit
      // `foo: undefined` (noise) or a real value (a behaviour change).
      'vue/require-default-prop': 'off',
      // Markdown renders through SafeMarkdown.vue, the one v-html in the app.
      'vue/no-v-html': 'error',
      // <nldd-*> are Lit web-components; their children use the native
      // HTML5 `slot=` attribute, which Vue otherwise flags as deprecated.
      // ConfirmDialog renders its default slot straight into nldd-modal-dialog
      // and PreviewHeader into nldd-toolbar, so their children are that
      // component's light-DOM children and carry the same native attribute.
      // An nldd-page, or a split view with more panes, is the root of its own
      // component when it fills a pane of MenuLayout.
      'vue/no-deprecated-slot-attribute': [
        'error',
        { ignore: ['nldd-page', 'nldd-navigation-split-view'], ignoreParents: ['/^nldd-/', 'ConfirmDialog', 'PreviewHeader'] },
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
  {
    // Tests define stand-in components inline, typically inside `vi.mock`.
    files: ['src/**/*.test.ts'],
    rules: {
      'vue/require-prop-types': 'off',
      'vue/one-component-per-file': 'off',
    },
  },
  {
    // The one exception to vue/no-v-html: its html is renderSafeMarkdown()
    // output, which ends in DOMPurify. Here and not as a comment in the
    // template, where it would be a second root node in dev builds.
    files: ['src/components/SafeMarkdown.vue'],
    rules: {
      'vue/no-v-html': 'off',
      // A custom element without a shadow root, not a Vue component.
      'vue/no-v-text-v-html-on-component': ['error', { allow: ['nldd-rich-text'] }],
    },
  },
];
