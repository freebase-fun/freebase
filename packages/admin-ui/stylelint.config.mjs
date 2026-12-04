/** @type {import('stylelint').Config} */
export default {
  ignoreFiles: ['**/node_modules/**', '**/dist/**', '**/vendor/**'],
  rules: {
    'color-no-hex': [true, { severity: 'error' }],
    'function-disallowed-list': [
      ['/^rgba?$/'],
      {
        message:
          'Use a design token (var(--bg-scrim-*), var(--shadow-*), var(--tint-*)) instead of raw rgb()/rgba().',
        severity: 'error',
      },
    ],
  },
};
