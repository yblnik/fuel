import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'coverage/**', 'seed/**'] },
  {
    files: ['**/*.ts', '**/*.mjs'],
    extends: [eslint.configs.recommended, ...tseslint.configs.recommended],
  },
);
