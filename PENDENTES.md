# Pendências — Adsplay Labs TV

Estado em 18/12/2026. Tudo que está no repositório está no ar e funcionando;
o que falta abaixo depende de passos fora do código.

---

## ⚠️ Com data marcada: aba `META 2027`

O `integrations/meta-sync.gs` deriva o nome da aba do ano corrente. A partir de
**1º de janeiro** ele procura `META 2027` na planilha Controle Comercial.

Sem a aba, o script falha com mensagem clara e **não apaga** os dados de 2026 —
mas a TV congela nos números do ano passado, e isso não é óbvio de fora.

Crie a aba com o mesmo layout da 2026: cabeçalho na linha 2, meses nas linhas
3 a 14, coluna B = mês, C = meta, D = atingido.

---

## Buzina de vendas — falta ligar

O código está pronto e no ar. A tela pode ser vista agora em
`adsplay-labs-tv.vercel.app/?buzina=demo`.

Faltam dois passos, ambos fora do repositório:

**1. Três variáveis de ambiente na Vercel** (projeto `adsplay-labs-tv`,
Settings → Environments → Production), marcando Production em cada uma:

| Key | Valor |
|---|---|
| `MONDAY_API_TOKEN` | Monday → sua foto → Desenvolvedores → Meus tokens de acesso |
| `MONDAY_WEBHOOK_SECRET` | uma senha qualquer, usada na URL do webhook |
| `FIREBASE_SERVICE_ACCOUNT` | o `.json` da service account, colado inteiro |

Depois **Redeploy** — variável nova só vale na próxima build.

**2. Webhook no board Negócios** (`7562719281`): Integrar → Webhooks → receita
"Quando o valor de uma coluna mudar", coluna **STATUS**, URL:

```
https://adsplay-labs-tv.vercel.app/api/monday-webhook?secret=SEU_SEGREDO
```

**Conferência sem risco antes do webhook:** abrir
`adsplay-labs-tv.vercel.app/api/bu-snapshot`. Se vier JSON com números, o token
do Monday está certo. Se vier `{"error":"monday indisponível"}`, parar.

**Ao testar, não use campanha real.** Mudar o STATUS de uma campanha de verdade
dispara as automações existentes, incluindo o e-mail de venda para o grupo
inteiro. Crie um item descartável.

---

## Visão de campanhas ativas por BU — bloqueada por definição

`api/bu-snapshot.js` está no ar e o tipo de mídia `BU_CAMPAIGNS` existe no
código, mas **a mídia não foi criada de propósito**.

Motivo: a conta não fecha com o relatório que a empresa já usa.

| | Relatório interno (16/12) | Consulta ao board Negócios |
|---|---|---|
| Total | 327 | 182 |
| Programática | 200 | 141 |
| Trigger | 23 | 35 |
| Pixel | 49 | 6 |
| Adsmax | 55 | não existe como PRODUTO ali |

O 182 é exato para "status = Campanha Ativa no board Negócios", mas essa não é a
definição que o relatório usa — ele agrega outros boards (Pixel tem o seu) e
provavelmente mais de um status.

**Publicar assim colocaria dois números conflitantes para a mesma métrica na
parede.** Antes de criar a mídia, descobrir o que gera aquele relatório e fazer a
TV ler a mesma fonte, ou reproduzir a conta e conferir contra o 327.

Quando for publicar: **republicar as regras do Firestore**, porque
`isValidMedia` trava a lista de tipos e rejeitaria `BU_CAMPAIGNS`. A mudança já
está em `firestore.rules` no repositório.

---

## Embed do Dokploy — bloqueado no servidor

O card existe (tipo `DASHBOARD` com moldura e zoom), mas
`3dokploy.adsplay.com.br` responde `frame-ancestors 'none'`, que proíbe iframe
por qualquer origem. **Nenhuma mudança no player resolve isso.**

Duas decisões pendentes:

1. Liberar `frame-ancestors` no servidor do 3dokploy para a origem da TV.
2. Se o painel exigir login, o cookie de sessão não é enviado num iframe
   cross-site. A saída limpa é pôr o player num subdomínio de `adsplay.com.br`
   (ex.: `tv.adsplay.com.br`), o que torna os dois same-site e resolve os dois
   problemas de uma vez.

---

## Migração para a organização Adsplay-Tech

Transferir o repositório no GitHub (Settings → Danger Zone → Transfer
ownership). **Não importar de novo na Vercel** — isso criaria um segundo
projeto, e o domínio, as variáveis e a Production Branch ficariam no antigo.

A Vercel acompanha a transferência sozinha, porque rastreia o id interno do
repositório, não o nome.

Fazer isso no começo de uma sessão, com tudo estável: a transferência tira o
acesso de push das sessões que tinham permissão ao caminho antigo.

---

## Limpezas pequenas

- Revogar o token da Vercel em `vercel.com/account/settings/tokens`, se ainda
  existir (foi criado para diagnóstico de deploy).
- `claude-code-vibe-coding`: apagar o campo Website nos metadados do GitHub (ele
  aponta para o domínio de redirect e já levou a investigar o projeto errado) e
  descrever o repositório como espelho de desenvolvimento.
- Apagar a branch `claude/beautiful-rubin-5wi8W` no repositório espelho.
- Conferir o card `SMART_SALES` na TV. O `sales-ingestion.gs` nunca foi
  instalado, então ele pode estar ocupando um lugar na playlist sem mostrar
  nada. Com o webhook do Monday, aquele script deixou de ser necessário.
