/** Testes unitários ficam ao lado do código (*.spec.ts); os de integração em test/ (*.e2e-spec.ts). */
const base = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
};

module.exports = {
  // Limite de workers: com 12 núcleos o padrão abre 11 ts-jest e esgota a memória do WSL quando duas specs rodam em paralelo.
  maxWorkers: 2,
  projects: [
    { ...base, displayName: 'unit', testMatch: ['<rootDir>/src/**/*.spec.ts'] },
    { ...base, displayName: 'e2e', testMatch: ['<rootDir>/test/**/*.e2e-spec.ts'] },
  ],
};
