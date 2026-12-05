import { defineConfig } from 'vitest/config';
import path from 'node:path';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  // maxWorkers: o padrão usa todos os núcleos (um jsdom por worker) e esgota a memória do WSL.
  test: { environment: 'jsdom', maxWorkers: 2 },
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
});
