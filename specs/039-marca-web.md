# spec-039 — Marca configurável na web: Loja Demo sem vestígio da OTILC

- Papel: frontend — ver docs/agents/roles/
- Agente sugerido: Faísca (Claude Code)
- Depende de: spec-038 (pacote de marca em `packages/shared/src/brand/`, `STORE_BRAND` e seed da demo)
- Pode rodar em paralelo com: spec-038, depois que a Faísca confirmar os campos do contrato de marca
- Branch: `spec-039-marca-web`

## Objetivo

A web sobe com `STORE_BRAND=otilc` (padrão, idêntica à de hoje) ou `STORE_BRAND=demo`. Na Loja Demo, nenhuma tela da loja ou do painel mostra a OTILC: nome, "Veja além", logo, olho vivo, cores prata e azul, fontes da marca e história da marca. Um teste no navegador prova isso no CI.

## Contexto

- Decisões do Pedro (2026-12-05) na nota "Grilling marca configurável" do fichário "Fluxo OTILC", com as 15 recomendações aceitas. A spec-038 (Forja) cria o pacote de marca, a env `STORE_BRAND` na API, o seed `demo-00.json` e troca o cookie do admin para `admin_session`.
- Reconhecimento da Formiga em main a5b3442:
  - Texto: `layout.tsx:6-8` (title "OTILC · Veja além", template "%s · OTILC", description), `site-chrome.tsx:14` (aria), `admin/login/page.tsx:22,30`, `admin-nav.tsx:59`, home `(loja)/page.tsx:91`. Há outros "Veja Além"/"OTILC." no rodapé e nas páginas. A Faísca levanta a lista completa com o grafo antes de começar.
  - Assets em `public/brand/` (favicon-32, apple-touch-icon, eye, logo, logo-sm, tilc). O `eye.webp` aparece em login:20, `not-found.tsx:10`, `checkout.tsx:47` e home:174. O `logo-sm` aparece em login:13 e `admin-nav.tsx:61`.
  - Cores: tokens `--steel`/`--info`/`--chrome` em `globals.css:2-43`. `live-eye.tsx:120-121` tem SILVER e BLUE fixos, e `layout.tsx:11` tem themeColor `#09090a`.
  - Fontes da identidade (spec-037): Archivo, Instrument Serif e Space Mono.
  - Condição da peça: `condition.tsx` (null vira "NOVO"), `product-card.tsx:65` e o editor de produto do painel.
  - Muitas menções a "otilc" no código são só imports `@otilc/shared`. Elas não mudam.

## Regras

### Marca ativa

- A web lê `STORE_BRAND` no servidor e resolve o pacote com o `resolveBrand` do shared. Sem valor, `otilc`. A marca entra no build: um build por marca.
- O pacote só é lido em Server Components e módulos de servidor. Componentes cliente recebem por props só o que exibem. Assim o JS servido na demo não carrega textos nem paleta da OTILC.
- `apps/web/.env.example` ganha `STORE_BRAND=otilc`.
- A chave do carrinho no navegador (`otilc:cart:v1`, `cart-context.tsx:26`) chega ao componente por prop. A OTILC mantém a chave atual, para nenhum carrinho aberto se perder; a demo usa uma chave neutra.

### Textos, assets e cores

- Todo texto de marca visível sai do pacote: metadata (title, template, description, themeColor, ícones), arias, home, rodapé, 404, checkout, login e menu do painel.
- Os assets vão de `public/brand/` para `public/brands/otilc/`, e os caminhos vêm do pacote. O resultado na OTILC é o mesmo de hoje.
- A Loja Demo usa como `logo` e `logoSmall` um wordmark "Loja Demo" só de texto em SVG, com favicon e apple-touch-icon simples, em `public/brands/demo/`. Não tem logo desenhado nem `eye`/`wordmark`.
- Os tokens de `globals.css` passam a ser valores por marca (atributo `data-brand` no `<html>` ou um CSS por marca). SILVER e BLUE ficam dentro do `live-eye.tsx`, que só a OTILC usa: ele é carregado por `next/dynamic` apenas quando `features.liveEye` está ligada. A paleta da demo é a do pacote (grafite com um acento só).
- As fontes ficam fora do contrato da 038 e mudam pelo CSS por marca. A OTILC mantém as três de hoje e a demo usa a pilha de fontes do sistema, sem fonte nova.
- Os campos do pacote estão na nota "spec-038 Marca configurável". Se faltar algum texto (ticker, "Sobre o drop", 404...), a Faísca pede à Bússola, que leva à Forja.

### Blocos ligados pela config

- `features.liveEye`: liga o olho vivo (carregado sob demanda) da home e as imagens do olho (404, checkout, login). Desligado, a demo mostra um hero genérico com título e texto do pacote, sem animação nova, e as outras telas ficam sem a imagem.
- `features.brandStory`: liga o footer-mark e a arte do login com "Veja além" (heroTitle + heroHighlight). Desligado, eles não renderizam.
- `features.condition`: desligado, somem o badge de condição, o "NOVO" e a explicação na página do produto, e o campo some do editor de produto no painel. A API e os dados não mudam.
- Na demo, as três ficam desligadas, como define a 038.

### Imagens do seed demo

Os nomes vêm do `demo-00.json` da 038. Os arquivos ficam em `apps/web/public/products/demo/<nome>-{400,800}.webp`, no padrão das imagens atuais. São ilustrações planas e neutras (silhueta da peça em fundo liso), geradas por script local fora do repositório, sem marca real, sem foto de terceiros e sem dependência nova no `package.json`.

### E2E

- Um spec novo, `e2e/marca-demo.spec.ts`, roda com `STORE_BRAND=demo` e o seed demo. Ele visita home, produto, carrinho, pagamento Pix, página do pedido, 404, login do admin e, logado, painel, produtos, editor de produto e pedidos. Em cada tela, falha se:
  - o HTML servido casar com `/OTILC/i`, `/veja além/i` ou `/tilc/i`;
  - houver pedido de rede para `/brands/otilc/`;
  - algum token de cor do `:root` tiver valor da paleta OTILC;
  - houver badge de condição.
    As regex são literais.
- Na OTILC, os specs atuais continuam como estão, e um teste novo confirma o title "OTILC · Veja além", o logo e o olho vivo na home.
- Checagem do build da demo: nenhum arquivo em `apps/web/.next/static` casa com `/OTILC/i` ou `/veja além/i`.

### CI

- Em `.github/workflows/ci.yml`, os jobs `build` e `e2e-web` ganham matriz `STORE_BRAND: [otilc, demo]`. Na demo, o `e2e-web` roda o seed demo e só o `marca-demo.spec.ts`. A checagem do build da demo entra no job `build`.
- O workflow continua com 8 jobs. No PR aparecem 11 checks, porque `build`, `e2e-web` e `compose` rodam nas duas marcas. Todos verdes. É mudança de workflow autorizada por esta spec. A Forja faz a segunda revisão dessa parte.

## Arquivos permitidos

Somente estes caminhos podem ser criados ou alterados:

- `apps/web/src/**` (sem mudar `apps/web/src/lib/admin-api.mock.ts`)
- `apps/web/public/brand/**` (mover para `public/brands/otilc/`), `apps/web/public/brands/**` (novo) e `apps/web/public/products/demo/**` (novo)
- `apps/web/.env.example`
- `apps/web/next.config.ts`, só se a marca no build exigir
- `turbo.json` (só `STORE_BRAND` na env do build, para o cache não devolver o build de outra marca)
- `e2e/**` e `playwright.config.ts` (projeto ou env da demo)
- `.github/workflows/ci.yml` (só a matriz de `build` e `e2e-web` e a checagem do build da demo)
- `README.md` (como subir a web como Loja Demo)
- `specs/039-marca-web.md`

## Fora do escopo

- `packages/shared/**`, a API e o seed: são da 038. Se o contrato não cobrir algo, a Faísca pede à Bússola e não edita o shared.
- Renomear `@otilc/*`, o banco ou o repositório. Se um nome interno aparecer no HTML ou no JS servido da demo, a Faísca reporta à Bússola em vez de renomear.
- O modo mock do painel (`admin-api.mock.ts`), que só roda em dev.
- Teste de regressão visual por screenshot e qualquer dependência nova.
- Deploy da demo e `render.yaml`.
- Os arquivos que continuam em `public/brands/otilc/` no build da demo. Não há link para eles; ver notas para o revisor.

## Critérios de aceite

- [ ] `e2e/marca-demo.spec.ts` verde: nenhuma das telas listadas casa com `/OTILC/i`, `/veja além/i` ou `/tilc/i`; nenhum pedido a `/brands/otilc/`; nenhum token com valor da paleta OTILC; nenhum badge de condição.
- [ ] Na demo, title, favicon e apple-touch-icon são da Loja Demo, e a home mostra o hero genérico sem olho vivo.
- [ ] Na OTILC, os specs E2E atuais passam sem mudar asserções, e o teste novo encontra o title "OTILC · Veja além", o logo e o olho vivo.
- [ ] Unitários (vitest) dos blocos ligados pela config: condição, olho vivo e história da marca, ligados e desligados.
- [ ] Build da demo: nenhum arquivo em `apps/web/.next/static` casa com `/OTILC/i` ou `/veja além/i`.
- [ ] Imagens do seed demo existem para todo produto do `demo-00.json`, nas versões 400 e 800.
- [ ] CI verde no PR (8 jobs, 11 checks); `build` e `e2e-web` verdes nas duas marcas.
- [ ] `npm run format:check && npm run typecheck && npm test && npm run test:e2e:web` verdes.

## Notas para o revisor

- Confira a OTILC tela a tela contra a main: textos, cores, fontes, olho vivo e assets iguais. O Pedro faz a conferência visual no preview.
- Confira que o pacote de marca não chega a componente cliente inteiro (só props exibidas) e que a checagem do `.next/static` roda de verdade no CI.
- Os arquivos de `public/brands/otilc/` continuam no build da demo sem link. É uma ressalva aceita nesta spec; tirá-los do build por marca fica para o script de setup por cliente.
- Mudança de workflow: segunda revisão da Forja.
