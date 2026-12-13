import { createServer, type IncomingMessage } from 'node:http';
import { FAIL_CEP, STUB_PORT, UNKNOWN_CEP } from './env';

/**
 * Stub local do Melhor Envio e do ViaCEP para o E2E (spec-044). A API aponta para ele por
 * MELHOR_ENVIO_API_URL e VIACEP_API_URL; nenhuma chamada sai para a rede. O comportamento depende
 * só do CEP, para os testes não precisarem ligar e desligar nada:
 *
 * - CEP de destino `FAIL_CEP` (cotação): o Melhor Envio responde 500.
 * - CEP `UNKNOWN_CEP` (ViaCEP): `{ "erro": true }`.
 * - qualquer outro CEP: PAC, SEDEX e um serviço com erro (que a loja não mostra).
 */
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => resolve(body));
  });
}

const server = createServer((req, res) => {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const url = new URL(req.url ?? '/', 'http://stub');

  if (req.method === 'GET' && url.pathname === '/health') return send(200, { ok: true });

  if (req.method === 'POST' && url.pathname === '/api/v2/me/shipment/calculate') {
    void readBody(req).then((raw) => {
      let to = '';
      try {
        to = String((JSON.parse(raw) as { to?: { postal_code?: string } }).to?.postal_code ?? '');
      } catch {
        return send(400, { message: 'corpo inválido' });
      }
      if (to === FAIL_CEP) return send(500, { message: 'falha simulada do provedor' });
      return send(200, [
        {
          id: 1,
          name: 'PAC',
          price: '23.79',
          delivery_time: 7,
          company: { id: 1, name: 'Correios' },
        },
        {
          id: 2,
          name: 'SEDEX',
          price: '41.90',
          delivery_time: 3,
          company: { id: 1, name: 'Correios' },
        },
        {
          id: 3,
          name: '.Package',
          error: 'Serviço indisponível para este CEP.',
          company: { id: 2, name: 'Jadlog' },
        },
      ]);
    });
    return;
  }

  const viacep = /^\/ws\/(\d{8})\/json\/?$/.exec(url.pathname);
  if (req.method === 'GET' && viacep) {
    if (viacep[1] === UNKNOWN_CEP) return send(200, { erro: true });
    return send(200, {
      cep: `${viacep[1]!.slice(0, 5)}-${viacep[1]!.slice(5)}`,
      logradouro: 'Rua de Exemplo',
      bairro: 'Centro',
      localidade: 'Cidade Exemplo',
      uf: 'CE',
    });
  }

  return send(404, { message: 'não encontrado' });
});

server.listen(STUB_PORT, '127.0.0.1');
