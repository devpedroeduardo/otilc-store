import { CepLookupError, parseViaCepResponse, ViaCepClient } from './viacep.client';

const found = {
  cep: '01001-000',
  logradouro: 'Praça da Sé',
  complemento: 'lado ímpar',
  unidade: '',
  bairro: 'Sé',
  localidade: 'São Paulo',
  uf: 'SP',
  estado: 'São Paulo',
  regiao: 'Sudeste',
  ibge: '3550308',
  gia: '1004',
  ddd: '11',
  siafi: '7107',
};

describe('parseViaCepResponse', () => {
  it('lê rua, bairro, cidade e UF (exemplo da página do ViaCEP)', () => {
    expect(parseViaCepResponse(found)).toEqual({
      street: 'Praça da Sé',
      district: 'Sé',
      city: 'São Paulo',
      state: 'SP',
    });
  });

  it('campo vazio vira null; UF fora da lista também', () => {
    expect(parseViaCepResponse({ ...found, logradouro: '', bairro: '  ', uf: 'XX' })).toEqual({
      street: null,
      district: null,
      city: 'São Paulo',
      state: null,
    });
  });

  it('CEP inexistente: erro como booleano ou texto → null', () => {
    expect(parseViaCepResponse({ erro: true })).toBeNull();
    expect(parseViaCepResponse({ erro: 'true' })).toBeNull();
  });

  it('corpo fora do formato é falha do provedor', () => {
    for (const body of [null, [], 'x', { ...found, localidade: 1 }]) {
      expect(() => parseViaCepResponse(body)).toThrow(CepLookupError);
    }
  });
});

describe('ViaCepClient', () => {
  it('consulta /ws/<cep>/json/ na URL base configurada', async () => {
    const fetchFn = jest.fn<Promise<Response>, Parameters<typeof fetch>>(
      async () => new Response(JSON.stringify(found), { status: 200 }),
    );
    const client = new ViaCepClient('http://127.0.0.1:3337', fetchFn as unknown as typeof fetch);
    await expect(client.lookup('01001000')).resolves.toMatchObject({ city: 'São Paulo' });
    expect(fetchFn.mock.calls[0][0]).toBe('http://127.0.0.1:3337/ws/01001000/json/');
  });

  it('recusa CEP fora de 8 dígitos sem chamar a rede; HTTP de erro e rede viram CepLookupError', async () => {
    const fetchFn = jest.fn(async () => new Response('{}', { status: 400 }));
    const client = new ViaCepClient('https://viacep.com.br', fetchFn as unknown as typeof fetch);
    await expect(client.lookup('../x')).rejects.toThrow('CEP inválido');
    expect(fetchFn).not.toHaveBeenCalled();
    await expect(client.lookup('01001000')).rejects.toThrow('HTTP 400');
    const offline = new ViaCepClient('https://viacep.com.br', (() =>
      Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch);
    await expect(offline.lookup('01001000')).rejects.toThrow('rede');
  });
});
