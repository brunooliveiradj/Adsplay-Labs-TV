/**
 * Webhook do Monday → buzina de vendas na TV.
 *
 * O executivo muda o STATUS de uma campanha para "Fechado/Ganho" no board
 * Negócios; o Monday chama esta função; ela lê os dados do item pela API e
 * grava em `sales` no Firestore. O player assina essa coleção e toma a tela.
 *
 * Por que a origem e não o e-mail: o e-mail que o Monday dispara é efeito
 * colateral. Parsear texto quebra em silêncio quando alguém mexe no template,
 * depende da caixa de alguém, e perde campos que aqui existem tipados.
 *
 * Segredos (variáveis de ambiente na Vercel, nunca no repositório):
 *   MONDAY_API_TOKEN       — token de leitura da API do Monday
 *   MONDAY_WEBHOOK_SECRET  — combinado com o Monday, vai na query da URL
 *   FIREBASE_SERVICE_ACCOUNT — o JSON da service account, inteiro
 */

import crypto from 'node:crypto';

// ---------------------------------------------------------------------------
// Board Negócios (CRM). Ids conferidos no próprio board, não adivinhados.
// ---------------------------------------------------------------------------
const BOARD_NEGOCIOS = '7562719281';
const COL_STATUS = 'deal_stage';

// O label é "Fechado/Ganho\"" — com uma aspa dupla sobrando, resquício de um
// colar antigo. Casar pelo texto exigiria reproduzir a aspa e quebraria em
// silêncio no dia em que alguém a corrigir. O índice é estável.
const STATUS_GANHO_INDEX = 1;

const COLS = {
  cliente: 'texto_curto228__1',
  tipo: 'status7__1',
  produto: 'sele__o_individual__1',
  investimento: 'n_mero__1',
  squad: 'status_Mjj4MqBo',   // "Squad OPEC": é o que tem os nomes (Pink, Yellow...)
  exec: 'pessoas3__1',
  sdr: 'pessoas4__1',
  cs: 'pessoas32__1',
  formatos: 'sele__o_m_ltipla_mkmfqfe6',
};

// Boards por squad, para a visão de campanhas ativas por BU que ainda não
// existe. Anotados aqui para não se perderem; nada neste arquivo os usa.
// Orange 4200598943 · Pink 2745486412 · Yellow 2745486656
// Black 18065014732 · Pixel 10023395495 · Red 18428996274

const FIREBASE_PROJECT = 'ai-studio-applet-webapp-a4037';
const FIREBASE_DATABASE = 'ai-studio-6747962b-4319-4fcd-b642-b54dbe551a9d';

// ---------------------------------------------------------------------------

export default async function handler(req, res) {
  // O Monday valida a URL mandando um desafio; tem de voltar igual, e isso
  // acontece antes de qualquer autenticação.
  if (req.body?.challenge) {
    return res.status(200).json({ challenge: req.body.challenge });
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'method not allowed' });

  const esperado = process.env.MONDAY_WEBHOOK_SECRET;
  if (!esperado || req.query.secret !== esperado) {
    // Sem detalhar o motivo: a URL é pública, e dizer "segredo errado" versus
    // "não configurado" entrega informação a quem está sondando.
    return res.status(401).json({ error: 'unauthorized' });
  }

  const evento = req.body?.event;
  if (!evento) return res.status(200).json({ ignored: 'sem evento' });

  const virouGanho =
    String(evento.boardId) === BOARD_NEGOCIOS &&
    evento.columnId === COL_STATUS &&
    Number(evento.value?.label?.index) === STATUS_GANHO_INDEX &&
    Number(evento.previousValue?.label?.index) !== STATUS_GANHO_INDEX;

  // 200 mesmo ao ignorar: um 4xx faria o Monday repetir a entrega e, pior,
  // desativar o webhook depois de alguns erros seguidos.
  if (!virouGanho) return res.status(200).json({ ignored: 'não é passagem para ganho' });

  try {
    const venda = await lerItem(evento.pulseId);
    if (!venda) return res.status(200).json({ ignored: 'item sem dados' });

    // Id determinístico: o mesmo item nunca vira duas vendas, mesmo que o
    // Monday reentregue o evento ou alguém volte o status e ganhe de novo.
    await gravarVenda(`monday-${evento.pulseId}`, venda);
    return res.status(200).json({ ok: true, item: evento.pulseId });
  } catch (err) {
    console.error('monday-webhook:', err);
    return res.status(500).json({ error: 'falha ao processar' });
  }
}

// ---------------------------------------------------------------------------
// Monday
// ---------------------------------------------------------------------------
async function lerItem(itemId) {
  const query = `query ($id: [ID!]) {
    items (ids: $id) {
      name
      column_values { id text value }
    }
  }`;

  const r = await fetch('https://api.monday.com/v2', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: process.env.MONDAY_API_TOKEN,
      'API-Version': '2024-10',
    },
    body: JSON.stringify({ query, variables: { id: [String(itemId)] } }),
  });

  const json = await r.json();
  if (json.errors) throw new Error('Monday: ' + JSON.stringify(json.errors));

  const item = json.data?.items?.[0];
  if (!item) return null;

  const porId = {};
  (item.column_values || []).forEach((c) => { porId[c.id] = c; });
  const texto = (id) => (porId[id]?.text || '').trim();

  const investimento = Number(String(texto(COLS.investimento)).replace(/[^\d.-]/g, '')) || 0;

  return {
    campanha: item.name || '',
    cliente: texto(COLS.cliente),
    tipo: texto(COLS.tipo),
    produto: texto(COLS.produto),
    formato: texto(COLS.formatos),
    squad: texto(COLS.squad),
    executivo: texto(COLS.exec),
    sdr: texto(COLS.sdr),
    cs: texto(COLS.cs),
    investimentoValor: investimento,
    soldAt: Date.now(),
    origem: 'monday',
    mondayItemId: String(itemId),
  };
}

// ---------------------------------------------------------------------------
// Firestore (REST + JWT, para não arrastar o firebase-admin para a função)
// ---------------------------------------------------------------------------
async function tokenGoogle() {
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  const agora = Math.floor(Date.now() / 1000);

  const b64 = (o) =>
    Buffer.from(JSON.stringify(o)).toString('base64url');

  const assinar = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    exp: agora + 3600,
    iat: agora,
  });

  const assinatura = crypto
    .createSign('RSA-SHA256')
    .update(assinar)
    .sign(sa.private_key, 'base64url');

  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${assinar}.${assinatura}`,
    }),
  });

  const json = await r.json();
  if (!json.access_token) throw new Error('token: ' + JSON.stringify(json));
  return json.access_token;
}

async function gravarVenda(docId, venda) {
  const token = await tokenGoogle();

  const fields = {};
  for (const [k, v] of Object.entries(venda)) {
    fields[k] = typeof v === 'number'
      ? (Number.isInteger(v) && k === 'soldAt' ? { integerValue: String(v) } : { doubleValue: v })
      : { stringValue: String(v ?? '') };
  }

  const url =
    `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT}` +
    `/databases/${encodeURIComponent(FIREBASE_DATABASE)}/documents/sales/${encodeURIComponent(docId)}`;

  const r = await fetch(url, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
  });

  if (!r.ok) throw new Error(`Firestore ${r.status}: ${await r.text()}`);
}
