import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'server/**/*', 'src/**/*', '*.ts', '*.js', '*.mjs'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
