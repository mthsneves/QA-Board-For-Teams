# Monday CP — MCP e revisão de criação

## Escopo desta implementação

- Tela **Monday · CP**, com os campos reais do board `18390643844`.
- Leitura paginada e manual de cards, incluindo nomes de épicos/stories nas colunas de relacionamento.
- Criação de qualquer tipo configurado nas colunas do CP, sem inventar labels.
- Revisão do payload exato, aceite explícito e confirmação separada da preparação.
- Origem opcional em um bug local ainda sem vínculo externo.
- Modo demonstrativo padrão: dados fictícios, sem rede, sem gravações na monday.

## Autenticação real

No desktop, selecione **Conexão real — OAuth da monday** e clique em **Entrar na monday**.
O Rust descobre os endpoints do MCP oficial, registra um cliente público via DCR e abre o
navegador com PKCE S256 e `state`. O retorno usa um listener temporário em loopback.
O aplicativo nunca coleta senha Microsoft e não utiliza os tokens do Quantum.

A empresa pode precisar aprovar o cliente e a URI de retorno local
`http://localhost:17845/callback`. O identificador público DCR é salvo localmente para
reutilizar o mesmo cliente; tokens e segredos não são persistidos. Se a política da empresa
não permitir clientes DCR, a conexão precisará de ajuste antes do uso real. Não há
aprovação automática. Apenas uma instância pode usar a porta de retorno por vez.

Tokens ficam apenas em memória e são descartados ao encerrar o processo. Ao reiniciar o
QA Board é necessário conectar novamente. Não há persistência ou renovação silenciosa.
Desconectar limpa a sessão local, mas não encerra a sessão Microsoft do navegador nem
revoga o consentimento na monday. O aplicativo não inicia automaticamente junto ao Windows.

## Segurança do envio

- O IPC não expõe uma ferramenta MCP genérica nem aceita GraphQL fornecido pela interface.
- As operações são fixas e restritas ao CP: consultar metadados, paginar cards e criar item.
- A preparação guarda um snapshot no Rust por até dez minutos; a confirmação recebe
  somente o identificador da revisão, não novos campos.
- A revisão é consumida antes da criação. Timeout/erro de criação não provoca retry
  automático; consulte o CP antes de preparar outra revisão.
- Um resultado já concluído pode ser consultado com a mesma revisão sem criar novamente.
- Nenhuma criação de board, grupo, coluna, label, comentário ou anexo foi implementada.
- A criação pode disparar automações já existentes da empresa, fora do controle do QA Board.

## Limites atuais

- Campos suportados na criação: texto, texto longo, status, dropdown (uma opção), número,
  pessoas por ID, data e relacionamento (um vínculo por coluna).
- Campos calculados e tipos não suportados são somente leitura.
- Opções de relacionamento vêm dos vínculos encontrados nas páginas carregadas do CP;
  não é feita busca livre em outros boards. Carregue mais páginas quando necessário.
- Relações sem texto/nomes retornados pela API aparecem como `—`; dados não são inventados.
- Criação de subitems, upload de evidências e edição remota ficam fora desta etapa.
- O MCP usa o `all_monday_api` com operações fixas. Seu schema é conferido em `tools/list`.
- A API é gratuita dentro da cota existente; o app não compra adicionais. Leituras e
  criações consomem a cota da conta, incluindo as chamadas via MCP.
- O fluxo real precisa ser validado no ambiente desktop com a aprovação da empresa.
  Não foi feita autenticação ou criação real durante o desenvolvimento.

## Validação local

```text
npm test
npm run lint
npm run build
cargo test --offline --manifest-path src-tauri/Cargo.toml
```

Os testes do front-end usam apenas demonstração/mocks. Os testes Rust deste módulo
verificam parsing JSON/SSE, correlação, restrição ao CP e domínios OAuth, sem rede externa.

Referências oficiais:

- https://developer.monday.com/api-reference/docs/integrate-with-monday-mcp
- https://developer.monday.com/api-reference/docs/mcp-dynamic-client-registration
- https://developer.monday.com/api-reference/docs/all-monday-api
- https://developer.monday.com/api-reference/docs/rate-limits
