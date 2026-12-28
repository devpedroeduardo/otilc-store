# spec-047: redesign da loja com motion

- Papel: frontend
- Agente sugerido: Claude Code (Faísca)
- Depende de: nenhuma
- Pode rodar em paralelo com: spec-045 (PR #69, não toca em `apps/web`)
- Branch: `spec-047-redesign-motion`

## Objetivo

Home, produto, carrinho, pagamento e pedido ganham uma direção visual própria da OTILC e um sistema de movimento único. Contrato, API, banco e regras de negócio não mudam.

## Contexto

O Pedro pediu em 2026-12-28 uma loja muito bonita, com motion design, que combine com a marca. O reconhecimento, as perguntas e as respostas dele estão na nota "Grilling redesign com motion" do Maestri. A história da marca é prata e azul: o olho azul fica prateado quando o personagem enxerga além.

Leia antes: `specs/037-redesign-web.md` (olho vivo, View Transitions e armadilhas de desempenho) e o `README.md`. As capturas de antes, nas duas marcas, estão em `/home/devpedroeduardo/otilc-store-wt/spec-047-antes`.

Ficam como estão: logo, olho vivo, fontes e fundo escuro. A cena do lago foi recusada pelo Pedro e não volta.

Skills: `frontend-design` antes do código, `vercel-react-view-transitions`, `break-ui`, `review-animations` no fim, `verification-before-completion` e `humanizer` na prosa.

## O que muda

### Direção visual

1. O azul é luz, raro e com sentido. A loja é preta e prata, e o azul aparece quando a pessoa enxerga ou escolhe algo: toque, seleção, foco e confirmação. Fundos e botões principais não viram azuis. Use `--info`, que já existe na paleta das duas marcas.
2. Antes do código, escreva um plano curto (cor, tipografia, layout e movimento) e critique o plano contra a marca. Ele entra no corpo do PR.
3. As fotos ficam, todas com o mesmo corte e a mesma moldura. Não apague o fundo nem altere cor, brilho ou forma da peça: a condição do seminovo precisa ser fiel. O cinza da peça vendida continua.

### Telas

- **Home:** no celular, duas peças por linha, com a de destaque na largura toda. Preço, tamanho e condição continuam legíveis nos cards estreitos. O número da peça fica legível sobre qualquer foto.
- **Produto:** a marca aparece além do cabeçalho e do rodapé, sem competir com a peça. Preço e botão de compra continuam fáceis de achar.
- **Carrinho e pagamento:** o painel "Seus dados" perde a rolagem própria (`globals.css:1267-1272`), e nenhum conteúdo sai cortado. O botão Finalizar é sempre alcançável pela rolagem da página. A linha de etapas marca a etapa em que a pessoa está e cabe em 390 px.
- **Pedido:** o pagamento vem antes do resumo. O resumo usa a largura toda, sem espremer nome e preço. Valem todos os estados: Pix aguardando, pago, expirado, indisponível e carregando.
- **Vazios, erro e 404 da loja** acompanham a direção nova.
- **Loja Demo:** mesma estrutura e mesmas respostas ao toque, com as cores e fontes dela, sem o olho e sem a abertura. O título do topo cabe sem encostar no selo.

### Movimento

1. O momento marcante é um só: o olho da home se abre na chegada, uma vez por visita (sessão do navegador), em até 1 s. Links e botões funcionam desde o primeiro instante, e o conteúdo não espera a abertura. O olho não aparece aberto para depois fechar e abrir.
2. O resto responde a uma ação: escolher, adicionar, remover, confirmar, trocar de tela. Até 300 ms, com exceção da troca de tela já existente. Nada de efeito de entrada em cada seção ao rolar.
3. A troca de telas e a reorganização dos cards continuam. O que hoje anima `filter`, `box-shadow`, `background-position` ou `width` na loja passa a usar `transform` e `opacity`, ou sai. Cor e borda podem mudar de estado, sem transição.
4. Durações e curvas ficam em tokens, em um lugar só. Movimento de hover só em aparelho com ponteiro fino.
5. Com `prefers-reduced-motion`, nada se desloca, e o olho já começa aberto.

### Textos

Os textos curtos podem mudar, sem mudar regra nem promessa (prazo, reserva, pagamento, condição). O corpo do PR lista cada texto que mudou, antes e depois. Os textos que vêm do pacote de marca, em `packages/shared`, não mudam.

## Corridas

Sem corridas. A spec não cria escrita nova no servidor nem muda pedido, reserva ou pagamento, e o envio do checkout continua com a trava de hoje. A marca de "abertura já vista" é só da aba e perder uma gravação custa uma animação repetida. O toque durante a abertura não é corrida de dados, mas tem teste (critério 6).

## Arquivos permitidos

- `apps/web/src/app/(loja)/**`, `apps/web/src/app/globals.css`, `apps/web/src/app/layout.tsx`, `apps/web/src/app/not-found.tsx`, `apps/web/src/app/error.tsx`
- `apps/web/src/components/**`, exceto `components/admin/**`
- Testes de `apps/web/src/**` ligados a esses arquivos
- `e2e/**`: spec novo desta tela e do movimento. Nos existentes, só seletor que dependa da marcação antiga, com a mesma verificação, e listado no PR
- `docs/agents/scorecard.md`, só a linha desta spec
- `specs/047-redesign-motion.md`

## Fora do escopo

- `packages/shared/**`, `apps/api/**`, `docs/api/**`, banco, `infra/**` e `.github/**`.
- Painel do administrador. Classe usada pelos dois só muda se o painel ficar igual.
- Dependência nova. Se for inevitável, pare e avise a Bússola antes.
- Tela do cartão (spec-046), fotos novas, PR #69, PR #71 e a worktree `demo-drop-01`.

## Critérios de aceite

- [ ] 1. `npm run format:check && npm run typecheck && npm test` e o build da web nas duas marcas verdes.
- [ ] 2. `npm run test:e2e:web` verde com `STORE_BRAND=otilc` e com `STORE_BRAND=demo`, uma marca por vez. Nenhum teste pulado, apagado ou enfraquecido.
- [ ] 3. Teste automático nas cinco telas: sem rolagem horizontal em 390 px, e o Finalizar visível e clicável em 390 e 1440 px depois de escolher o frete.
- [ ] 4. Teste automático com JavaScript desligado: home e produto mostram título, peças, fotos e preço.
- [ ] 5. Teste automático com `prefers-reduced-motion`: olho aberto na chegada, sem abertura nem deslocamento.
- [ ] 6. Teste automático da abertura: roda uma vez por visita, dura até 1 s, e um clique em "Ver as peças" durante ela funciona.
- [ ] 7. Trace do Chromium, no build de produção, na abertura, no hover do card, no adicionar ao carrinho e na troca de tela: as animações da loja usam só `transform` e `opacity`, e a mediana por quadro fica em até 17 ms.
- [ ] 8. Contraste AA medido em texto, botões, campos e foco, nas duas marcas. Foco visível em todo controle, só com o teclado.
- [ ] 9. Dados extremos (`break-ui`): nome longo, preço alto, carrinho com muitas peças, peça vendida, foto ausente e uma peça só. Nada cortado nem sobreposto em 390 e 1440 px.
- [ ] 10. JavaScript da home, do produto, do carrinho e do pedido medido antes e depois, no mesmo build. LCP da home e do produto não piora mais de 5% (mediana de 3, no mesmo aparelho simulado).
- [ ] 11. Painel do administrador sem mudança visual nas capturas de antes e depois.
- [ ] 12. Capturas de depois em 390 e 1440 px, nas duas marcas, com os mesmos nomes das de antes, incluindo Pix aguardando e pago. Um vídeo de até 60 s mostra a abertura, a troca de tela, o adicionar e o checkout.
- [ ] 13. `review-animations` aplicada ao diff, com os achados resolvidos ou explicados no PR.
- [ ] 14. Corpo do PR com o plano visual, a lista de textos antes e depois, as medições e o caminho das capturas e do vídeo.

## Notas para o revisor

- `filter: drop-shadow` e `backdrop-filter` perto do olho são refeitos a cada quadro. A spec-037 mediu isso e os evitou.
- O CI procura menções e cores da OTILC no JavaScript e no HTML da Loja Demo.
- Confira se a nova ordem das telas de pagamento e pedido manteve os avisos de erro, a contagem do prazo e o envio único do checkout.
