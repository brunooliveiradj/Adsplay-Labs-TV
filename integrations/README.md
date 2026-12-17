# Smart Media — Ingestão de Vendas (Google Apps Script)

Este diretório contém o script que lê os e-mails de venda de
`entradadecampanha@adsplay.com.br` e grava cada venda na coleção `sales` do
Firestore. O card **Smart Media · Vendas** (`SMART_SALES`) no Player exibe essas
vendas na TV em tempo real.

> **Por que Apps Script?** O app é uma SPA puramente frontend (sem backend). Um
> navegador não consegue ficar lendo e-mail em segundo plano, e a TV roda o
> Player sem ninguém logado. O Apps Script é um componente **sempre ligado, fora
> do navegador**, gratuito e com acesso nativo ao Gmail. Ele escuta a caixa e
> grava no Firestore; a TV só lê.

## Fluxo

```
Gmail (entradadecampanha@)  ──gatilho a cada 5 min──▶  Apps Script
   parseia SQUAD/STATUS/PI/INVESTIMENTO/... ──REST(service account)──▶ Firestore `sales`
                                                          │
                                                   onSnapshot (tempo real)
                                                          ▼
                                                 Player SMART_SALES (TV)
```

## Passo a passo de instalação

### 1. Criar a service account (grava no Firestore)
1. Google Cloud Console → projeto **ai-studio-applet-webapp-a4037** → *IAM e
   administrador → Contas de serviço → Criar conta de serviço*.
2. Papel: **Cloud Datastore User** (`roles/datastore.user`).
3. Crie uma **chave JSON** e baixe. Você vai usar dois campos: `client_email` e
   `private_key`.

### 2. Criar o projeto Apps Script
1. Logado como **entradadecampanha@adsplay.com.br**, abra https://script.google.com → *Novo projeto*.
2. Cole o conteúdo de [`sales-ingestion.gs`](./sales-ingestion.gs).
3. *Configurações do projeto* → marque **Mostrar arquivo appsscript.json** e
   confirme que os escopos do Gmail/UrlFetch serão solicitados na 1ª execução.

### 3. Guardar os segredos em Script Properties
*Configurações do projeto → Propriedades do script → Adicionar propriedade*:

| Propriedade        | Valor                                                        |
|--------------------|--------------------------------------------------------------|
| `SA_CLIENT_EMAIL`  | o `client_email` do JSON                                     |
| `SA_PRIVATE_KEY`   | o `private_key` do JSON (cole inteiro, com `\n` ou quebras)  |

> O script já trata `\n` escapado. Nunca coloque a chave no código/repo.

### 4. Configurar o filtro do Gmail (recomendado)
Para robustez, crie um **filtro** no Gmail de entradadecampanha@ que aplique a
label `Vendas` aos e-mails de venda, e troque no script:

```js
var GMAIL_QUERY = 'label:Vendas -label:Processado';
```

(O padrão atual usa `is:unread`, que também funciona.)

### 5. Testar
1. No editor, rode **`testParseAndWrite`** → autorize os escopos quando pedido →
   confira no Firestore (coleção `sales`) que um doc de teste foi criado. Apague
   o doc de teste depois.
2. Envie um e-mail de venda real para a caixa e rode **`processSalesInbox`**
   manualmente. Confirme o doc criado com os campos certos. Rode 2x para validar
   a **idempotência** (não duplica — usa o ID da mensagem como ID do doc).

### 6. Agendar
Rode **`installTrigger`** uma vez para criar o gatilho time-driven (a cada 5 min).
Pronto — daí em diante roda sozinho.

## Campos gravados em `sales`

| Campo               | Tipo    | Origem                                  |
|---------------------|---------|-----------------------------------------|
| `squad`             | string  | `SQUAD:`                                |
| `status`            | string  | `STATUS:`                               |
| `pi`                | string  | `PI:`                                   |
| `investimento`      | string  | `INVESTIMENTO:` (texto original)        |
| `investimentoValor` | number  | valor normalizado (R$ 80.000,00 → 80000)|
| `periodo`           | string  | `PERIODO:` (vazio → "A definir")        |
| `sdr`               | string  | `SDR:`                                  |
| `executivo`         | string  | `EXECUTIVO:`                            |
| `cs`                | string  | `CS:`                                   |
| `emailFrom`         | string  | remetente do e-mail                     |
| `soldAt`            | number  | timestamp (ms) do e-mail                |
| `createdAt`         | number  | timestamp (ms) da gravação              |
| `sourceMessageId`   | string  | ID da mensagem Gmail (= ID do doc)      |

## Regras do Firestore
A coleção `sales` é **somente leitura** para clientes e gravável apenas pela
service account (que ignora as rules via REST). Já está em `firestore.rules`:

```
match /sales/{saleId} {
  allow read: if true;
  allow write: if false;
}
```

Publique as regras no Firebase Console (Firestore → Regras) — o Vercel não
publica regras.

## Observações
- **Latência**: ~ o intervalo do gatilho (5 min). Mínimo prático ~1 min. Para
  "no segundo em que chega" seria necessário Gmail Pub/Sub + Cloud Functions
  (fora do escopo atual).
- **Parsing robusto**: hoje é regex sobre os campos fixos. Se o formato variar
  muito, dá para acrescentar um fallback via Gemini (UrlFetchApp), como nos
  outros smart cards.

---

# Meta do ano (Google Sheets → MONTHLY_GOAL)

[`meta-sync.gs`](./meta-sync.gs) lê a aba **META {ano}** da planilha *CONTROLE
COMERCIAL* e grava os valores no card **MONTHLY_GOAL**. A planilha vira a fonte
da verdade: ninguém digita meta no admin.

> **A TV não precisa de conta Google.** O Apps Script roda numa conta que já
> enxerga a planilha e escreve no Firestore; a TV só lê o Firestore, como
> sempre. A planilha continua privada — nada é publicado na web.

```
Planilha META 2026  ──gatilho a cada 1h──▶  Apps Script
  colunas B/C/D ──REST(service account)──▶ Firestore media/{id}.payload.months
                                                    │
                                             onSnapshot (tempo real)
                                                    ▼
                                           Player MONTHLY_GOAL (TV)
```

## Layout esperado da aba

| linha | conteúdo |
|---|---|
| 1 | em branco |
| 2 | cabeçalho (`Mês` \| `PROG + TRIGGER + PIXEL` \| `ATINGIDO` \| ...) |
| 3–14 | Janeiro … Dezembro |
| 15 | `TOTAL` — ignorada automaticamente |

Lê **B** (mês), **C** (meta) e **D** (atingido). As demais colunas são ignoradas.
Mês sem meta preenchida é pulado, para a TV não exibir 0%.

O nome da aba é derivado do ano (`META ` + ano), então a virada de ano é
automática — desde que a aba do ano novo exista com o mesmo layout. Se não
existir, o script falha com mensagem clara e **não apaga** os dados atuais.

## Instalação

### 1. Service account
Reaproveite a mesma do `sales-ingestion.gs` (papel **Cloud Datastore User**).
Não precisa criar outra.

### 2. Descobrir o ID do card
No admin, abra a mídia MONTHLY_GOAL para editar e copie o id do documento no
Firestore (Console → Firestore → coleção `media`). É o valor de
`MONTHLY_GOAL_MEDIA_ID`.

### 3. Criar o projeto Apps Script
1. Logado numa conta **com acesso de leitura à planilha**, abra
   https://script.google.com → *Novo projeto*.
2. Cole o conteúdo de [`meta-sync.gs`](./meta-sync.gs).

### 4. Script Properties
*Configurações do projeto → Propriedades do script*:

| Propriedade | Valor |
|---|---|
| `SA_JSON` | o arquivo `.json` da service account, colado inteiro |
| `MONTHLY_GOAL_MEDIA_ID` | id do documento da mídia MONTHLY_GOAL |

Colar o JSON inteiro evita o erro mais comum: estragar as quebras de linha da
chave privada ao copiar o campo na mão. Quem preferir os campos separados pode
usar `SA_CLIENT_EMAIL` e `SA_PRIVATE_KEY` — o script aceita os dois formatos, e
dá preferência ao `SA_JSON` quando ele existe.

O id da mídia sai sem precisar abrir o Firestore: no admin, o botão de TV no
card abre `/m/<id>`, e o id é o pedaço final da URL.

### 5. Conferir antes de ligar
Rode **`dryRunMeta`** e veja o log. Ele mostra mês a mês o que *seria* gravado,
sem escrever nada. Confira contra a planilha antes de seguir.

### 6. Ligar o gatilho
*Gatilhos → Adicionar gatilho* → função **`syncMetaToTv`**, origem *Baseado em
tempo*, a cada **1 hora**.

## O que o script NÃO faz

- Não apaga nem reescreve o documento inteiro: usa `updateMask` em
  `payload.months` e `payload.year`, preservando `title`, `type`, `company` e os
  demais campos do payload.
- Não toca em nenhuma outra mídia nem em nenhuma outra coleção.
- Não escreve na planilha. É leitura apenas.
