/**
 * Campanhas ativas por BU, lidas do Monday sob demanda.
 *
 * A TV chama este endpoint e recebe o agregado pronto. O token do Monday fica
 * aqui no servidor — numa SPA ele estaria no navegador de uma TV sem supervisão,
 * o que é o mesmo que publicá-lo.
 *
 * Sem Firestore no meio e sem tarefa agendada: o número é sempre o do momento,
 * e não há uma segunda cópia do dado para dessincronizar. O custo é depender do
 * Monday no momento da renderização, e o card guarda o último valor bom para
 * cobrir uma falha pontual.
 *
 * Segredo (variável de ambiente na Vercel):
 *   MONDAY_API_TOKEN
 */

const BOARD_NEGOCIOS = '7562719281';
const COL_STATUS = 'deal_stage';
const COL_PRODUTO = 'sele__o_individual__1';
const COL_INVESTIMENTO = 'n_mero__1';

// Id do label "Campanha Ativa" na coluna STATUS. Como no webhook, casamos pelo
// id e não pelo texto: o texto é editável na interface do Monday.
const STATUS_ATIVA = 7;

// Produto → BU. Mesma divisão do card NORTH_STAR: Core é a Programática, New é
// o resto. Produto que não estiver aqui entra em New e aparece na lista, em vez
// de sumir silenciosamente do total.
const BU_DE = {
  'Programática': 'Core',
  'Programática + Performance': 'Core',
};
const buDe = (produto) => BU_DE[produto] || 'New';

// Cache curto no processo. Várias TVs pedem a mesma coisa ao mesmo tempo, e o
// número muda devagar: não faz sentido uma chamada ao Monday por TV.
const CACHE_MS = 3 * 60 * 1000;
let cache = { quando: 0, dados: null };

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'method not allowed' });

  if (cache.dados && Date.now() - cache.quando < CACHE_MS) {
    res.setHeader('Cache-Control', 'public, max-age=60');
    return res.status(200).json({ ...cache.dados, cached: true });
  }

  try {
    const itens = await lerCampanhasAtivas();

    const porProduto = {};
    let totalCampanhas = 0;
    let totalValor = 0;

    for (const it of itens) {
      const produto = it.produto || 'Sem produto';
      if (!porProduto[produto]) porProduto[produto] = { produto, bu: buDe(produto), campanhas: 0, valor: 0 };
      porProduto[produto].campanhas += 1;
      porProduto[produto].valor += it.valor;
      totalCampanhas += 1;
      totalValor += it.valor;
    }

    const produtos = Object.values(porProduto).sort((a, b) => b.valor - a.valor);

    const bus = ['Core', 'New'].map((nome) => {
      const doBu = produtos.filter((p) => p.bu === nome);
      return {
        bu: nome,
        campanhas: doBu.reduce((t, p) => t + p.campanhas, 0),
        valor: doBu.reduce((t, p) => t + p.valor, 0),
        produtos: doBu,
      };
    }).filter((b) => b.campanhas > 0);

    const dados = {
      atualizadoEm: Date.now(),
      totalCampanhas,
      totalValor,
      bus,
    };

    cache = { quando: Date.now(), dados };
    res.setHeader('Cache-Control', 'public, max-age=60');
    return res.status(200).json(dados);
  } catch (err) {
    console.error('bu-snapshot:', err);
    // Serve o cache vencido se houver: um número de alguns minutos atrás é
    // melhor que uma tela vazia na parede.
    if (cache.dados) return res.status(200).json({ ...cache.dados, stale: true });
    return res.status(502).json({ error: 'monday indisponível' });
  }
}

async function lerCampanhasAtivas() {
  const query = `query ($board: ID!, $cursor: String) {
    boards (ids: [$board]) {
      items_page (
        limit: 500
        cursor: $cursor
        query_params: { rules: [{ column_id: "${COL_STATUS}", compare_value: [${STATUS_ATIVA}], operator: any_of }] }
      ) {
        cursor
        items {
          id
          column_values (ids: ["${COL_PRODUTO}", "${COL_INVESTIMENTO}"]) { id text }
        }
      }
    }
  }`;

  const itens = [];
  let cursor = null;

  // Páginas, não uma leitura única: o board tem milhares de itens e o filtro
  // pode crescer. Teto de 10 voltas para nunca girar sem fim.
  for (let volta = 0; volta < 10; volta++) {
    const r = await fetch('https://api.monday.com/v2', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: process.env.MONDAY_API_TOKEN,
        'API-Version': '2024-10',
      },
      body: JSON.stringify({ query, variables: { board: BOARD_NEGOCIOS, cursor } }),
    });

    const json = await r.json();
    if (json.errors) throw new Error('Monday: ' + JSON.stringify(json.errors));

    const page = json.data?.boards?.[0]?.items_page;
    if (!page) break;

    for (const item of page.items || []) {
      const porId = {};
      (item.column_values || []).forEach((c) => { porId[c.id] = c.text || ''; });
      itens.push({
        produto: (porId[COL_PRODUTO] || '').trim(),
        valor: Number(String(porId[COL_INVESTIMENTO] || '').replace(/[^\d.-]/g, '')) || 0,
      });
    }

    cursor = page.cursor;
    if (!cursor) break;
  }

  return itens;
}
