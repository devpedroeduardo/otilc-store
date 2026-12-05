import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import * as shared from '../../../../packages/shared/src/brand';

// Os nomes que o stub do navegador precisa cobrir são os do pacote de marca real.
const stub = createRequire(import.meta.url)('./shared-brand-client-stub.js') as Record<
  string,
  unknown
>;

describe('stub do pacote de marca no navegador', () => {
  it('cobre todo valor que o pacote real exporta, menos as duas marcas prontas', () => {
    // `otilcBrand` e `demoBrand` ficam fora: o nome da primeira citaria a OTILC no JS da demo.
    const expected = Object.keys(shared).filter((n) => n !== 'otilcBrand' && n !== 'demoBrand');
    expect(Object.keys(stub).sort()).toEqual(expected.sort());
  });

  it('lança erro ao ler qualquer nome, em vez de devolver undefined', () => {
    for (const name of Object.keys(stub)) {
      expect(() => stub[name], name).toThrow('só pode ser lido no servidor');
    }
  });
});
