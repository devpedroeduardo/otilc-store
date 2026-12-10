import { createHash } from 'node:crypto';
import { formatBRL } from '@otilc/shared';
import { escapeHtml, renderOrderConfirmation } from './order-confirmation.template';

const input = {
  brandName: 'OTILC',
  number: 42,
  customerName: 'Ana Souza',
  subtotalCents: 25980,
  shippingCents: 0,
  totalCents: 25980,
  // Pedido anterior ao frete: o e-mail fica igual ao de antes da spec-044.
  shipping: null,
  items: [
    { productName: 'Camiseta Preta', size: 'M', quantity: 2, unitPriceCents: 9990 },
    { productName: 'Boné Veja Além', size: 'Único', quantity: 1, unitPriceCents: 6000 },
  ],
  storeUrl: 'https://loja.example.test',
  contact: 'atendimento@example.com',
};

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

describe('renderOrderConfirmation (spec-036)', () => {
  // Hashes do HTML e do texto gerados antes da spec-038, com "OTILC" fixo no template.
  it('na OTILC, assunto, HTML e texto continuam idênticos aos de antes da marca configurável', () => {
    const cases = [
      {
        contact: input.contact,
        html: 'ce31c49f1c8a2857dd6d90241ab30c8bce7b54107d3af799940fb0b854f77f2e',
        text: '3c618b91ad8a716a6ec7a141540810d84454b6aaf4b0dd6477c4fc67f33208b0',
      },
      {
        contact: null,
        html: '95118b6bcc22b7e2dbc5ed07c029d49e37fd8573871a92ae29448c5bea354654',
        text: 'd087cd306574c8c8b40ce86c1720e1243d07730b420bb2a3f915192e0441a3ea',
      },
    ];
    for (const expected of cases) {
      const rendered = renderOrderConfirmation({ ...input, contact: expected.contact });
      expect(rendered.subject).toBe('Pedido nº 42 confirmado');
      expect(sha256(rendered.html)).toBe(expected.html);
      expect(sha256(rendered.text)).toBe(expected.text);
    }
  });

  it('na Loja Demo, o e-mail traz o nome da marca e nada da OTILC (spec-038)', () => {
    const demo = {
      ...input,
      brandName: 'Loja Demo',
      items: [{ productName: 'Camiseta Básica', size: 'M', quantity: 1, unitPriceCents: 9990 }],
    };
    for (const contact of [demo.contact, null]) {
      const { subject, html, text } = renderOrderConfirmation({ ...demo, contact });
      expect(html).toContain('>Loja Demo</p>');
      for (const body of [subject, html, text]) expect(body).not.toMatch(/OTILC/i);
    }
  });

  it('assunto com o número do pedido', () => {
    expect(renderOrderConfirmation(input).subject).toBe('Pedido nº 42 confirmado');
  });

  it('HTML e texto trazem cada item, o total via formatBRL, o link da loja e os próximos passos', () => {
    const { html, text } = renderOrderConfirmation(input);
    for (const body of [html, text]) {
      expect(body).toContain('Pedido nº 42 confirmado');
      expect(body).toContain('Ana Souza');
      expect(body).toContain('Camiseta Preta');
      expect(body).toContain('Boné Veja Além');
      expect(body).toContain('Único');
      expect(body).toContain(formatBRL(9990));
      expect(body).toContain(formatBRL(6000));
      expect(body).toContain(formatBRL(25980));
      expect(body).toContain('https://loja.example.test');
      expect(body).toContain('Próximos passos');
      expect(body).toContain('fila de separação');
    }
    expect(html).toContain('href="https://loja.example.test"');
    expect(text).toContain(`- Camiseta Preta (tamanho M) · 2 × ${formatBRL(9990)}`);
    expect(text).toContain(`Total: ${formatBRL(25980)}`);
  });

  it('com contato: reply-to no rodapé e a frase de responder o e-mail', () => {
    const { html, text } = renderOrderConfirmation(input);
    for (const body of [html, text]) {
      expect(body).toContain('atendimento@example.com');
      expect(body).toContain('é só responder este e-mail');
    }
    expect(html).toContain('href="mailto:atendimento@example.com"');
  });

  it('sem contato: nem linha de contato nem a frase de responder', () => {
    const { html, text } = renderOrderConfirmation({ ...input, contact: null });
    for (const body of [html, text]) {
      expect(body).not.toContain('Contato');
      expect(body).not.toContain('mailto:');
      expect(body).not.toContain('responder este e-mail');
    }
  });

  it('dados do pedido saem escapados no HTML', () => {
    const { html } = renderOrderConfirmation({
      ...input,
      customerName: '<script>alert("x")</script>',
      items: [
        {
          productName: 'Camiseta "A" & <b>B</b>',
          size: "<img src='x'>",
          quantity: 1,
          unitPriceCents: 100,
        },
      ],
      storeUrl: 'https://loja.example.test/"><script>',
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(html).toContain('Camiseta &quot;A&quot; &amp; &lt;b&gt;B&lt;/b&gt;');
    expect(html).toContain('&lt;img src=&#39;x&#39;&gt;');
  });

  it('sem imagem remota nem pixel de rastreio', () => {
    const { html } = renderOrderConfirmation(input);
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/url\(/i);
  });

  it('escapeHtml cobre os cinco caracteres especiais', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
  });

  it('com frete: subtotal, frete com serviço, transportadora e prazo, e total (spec-044)', () => {
    const { html, text } = renderOrderConfirmation({
      ...input,
      subtotalCents: 25980,
      shippingCents: 2379,
      totalCents: 28359,
      shipping: {
        method: 'carrier',
        serviceName: 'PAC',
        carrierName: 'Correios',
        deliveryDays: 9,
        pickupAddress: null,
      },
    });
    expect(text).toContain(`Subtotal: ${formatBRL(25980)}`);
    expect(text).toContain(`Frete: PAC (Correios), até 9 dias úteis: ${formatBRL(2379)}`);
    expect(text).toContain(`Total: ${formatBRL(28359)}`);
    expect(html).toContain('Frete: PAC (Correios), até 9 dias úteis');
    expect(html).toContain(escapeHtml(formatBRL(2379)));
    expect(html).toContain(escapeHtml(formatBRL(28359)));
    expect(text).not.toContain('Retire em');
  });

  it('na retirada: frete grátis e o endereço de retirada escapado (spec-044)', () => {
    const { html, text } = renderOrderConfirmation({
      ...input,
      shipping: {
        method: 'pickup',
        serviceName: 'Retirada',
        carrierName: null,
        deliveryDays: 1,
        pickupAddress: 'Rua <Exemplo>, 100',
      },
    });
    expect(text).toContain('Frete: Retirada, até 1 dia útil: grátis');
    expect(text).toContain('Retire em: Rua <Exemplo>, 100');
    expect(html).toContain('Retire em: Rua &lt;Exemplo&gt;, 100');
    expect(html).not.toContain('<Exemplo>');
  });
});
