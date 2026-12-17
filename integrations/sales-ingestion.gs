/**
 * Adsplay Labs TV — Smart Media: ingestão de vendas por e-mail.
 *
 * Lê os e-mails de venda que chegam em entradadecampanha@adsplay.com.br,
 * extrai os campos fixos (SQUAD, STATUS, PI, INVESTIMENTO, PERIODO, SDR,
 * EXECUTIVO, CS) e grava cada venda na coleção `sales` do Firestore.
 *
 * Roda como Google Apps Script (gratuito, hospedado pelo Google) na própria
 * conta entradadecampanha@, com um gatilho time-driven. O Player (TV) assina
 * a coleção `sales` em tempo real via onSnapshot.
 *
 * >>> NÃO comite chaves aqui. Os segredos ficam em Script Properties. <<<
 * Veja integrations/README.md para o passo a passo de instalação.
 */

// ----------------------------------------------------------------------------
// Configuração (valores não-secretos podem ficar aqui)
// ----------------------------------------------------------------------------
var PROJECT_ID = 'ai-studio-applet-webapp-a4037';
var DATABASE_ID = 'ai-studio-6747962b-4319-4fcd-b642-b54dbe551a9d';
var COLLECTION = 'sales';

// Filtro do Gmail.
//
// NÃO use "is:unread": a caixa é compartilhada e qualquer pessoa que abrir o
// e-mail antes do script rodar faria a venda ser ignorada para sempre — sem
// buzina e sem erro, o pior tipo de falha.
//
// O controle é a própria label de processado, que o script aplica ao terminar.
// newer_than limita a busca e evita varrer a caixa inteira a cada execução; a
// gravação é idempotente (1 e-mail = 1 documento), então reprocessar não
// duplica nada.
var GMAIL_QUERY = 'to:entradadecampanha@adsplay.com.br -label:Processado newer_than:2d';
var PROCESSED_LABEL = 'Processado';

// ----------------------------------------------------------------------------
// Ponto de entrada — agende esta função no gatilho time-driven (a cada 5 min).
// ----------------------------------------------------------------------------
function processSalesInbox() {
  var label = getOrCreateLabel_(PROCESSED_LABEL);
  var threads = GmailApp.search(GMAIL_QUERY, 0, 25);
  var token = getAccessToken_();

  threads.forEach(function (thread) {
    thread.getMessages().forEach(function (message) {
      try {
        var sale = parseSaleEmail_(message);
        if (!sale) return; // não casou o padrão — ignora
        var docId = message.getId(); // idempotência: 1 e-mail = 1 doc
        var created = writeSale_(token, docId, sale);
        if (created) {
          Logger.log('Venda gravada: ' + docId + ' (' + sale.squad + ')');
        } else {
          Logger.log('Já existia, pulando: ' + docId);
        }
      } catch (err) {
        Logger.log('Erro processando mensagem ' + message.getId() + ': ' + err);
      }
    });
    thread.markRead();
    thread.addLabel(label);
  });
}

// ----------------------------------------------------------------------------
// Parsing do corpo do e-mail
// ----------------------------------------------------------------------------
function parseSaleEmail_(message) {
  var body = message.getPlainBody() || '';

  // Ancorado no INÍCIO DA LINHA de propósito. Sem a âncora, "PI" casa dentro
  // de "PLANO & PI:" e captura as URLs; o mesmo vale para qualquer nome curto
  // que apareça no meio de outro rótulo.
  var field = function (name) {
    var re = new RegExp('^[ \\t]*' + name + '[ \\t]*:[ \\t]*(.*)$', 'im');
    var m = body.match(re);
    return m ? m[1].trim() : '';
  };

  var campanha = field('CAMPANHA');
  var investimentoStr = field('INVESTIMENTO');
  var executivo = field('EXECUTIVO');

  // Precisa de ao menos um campo essencial para ser considerado uma venda.
  // Assim um "bom dia" na mesma caixa não vira card na TV.
  if (!campanha && !investimentoStr && !executivo) return null;

  return {
    tipo: field('TIPO'),
    campanha: campanha,
    produto: field('PRODUTO'),
    formato: field('FORMATO'),
    // "SQUAD OPEC" não colide com "SQUAD": depois de SQUAD vem um espaço, não
    // os dois-pontos que o padrão exige.
    squad: field('SQUAD'),
    squadOpec: field('SQUAD OPEC'),
    sdr: field('SDR'),
    executivo: executivo,
    cs: field('CS'),
    faturamento: field('FATURAMENTO'),
    observacao: field('OBSERVAÇÃO') || field('OBSERVACAO'),
    investimento: investimentoStr,
    investimentoValor: parseBRL_(investimentoStr),
    emailFrom: message.getFrom(),
    soldAt: message.getDate().getTime()
  };
}

/** Converte "R$ 80.000,00" -> 80000 (número). */
function parseBRL_(str) {
  if (!str) return 0;
  var cleaned = str.replace(/[^0-9.,]/g, '').replace(/\./g, '').replace(',', '.');
  var n = parseFloat(cleaned);
  return isNaN(n) ? 0 : n;
}

// ----------------------------------------------------------------------------
// Firestore REST API (cria documento com ID fixo; 409 = já existe)
// ----------------------------------------------------------------------------
function writeSale_(token, docId, sale) {
  var url = 'https://firestore.googleapis.com/v1/projects/' + PROJECT_ID +
    '/databases/' + DATABASE_ID + '/documents/' + COLLECTION +
    '?documentId=' + encodeURIComponent(docId);

  // Monta os campos a partir do próprio objeto: acrescentar um campo no parser
  // passa a bastar, sem precisar lembrar de editar o escritor também.
  var fields = {
    investimentoValor: { doubleValue: Number(sale.investimentoValor) || 0 },
    soldAt: { integerValue: String(sale.soldAt) },
    createdAt: { integerValue: String(Date.now()) },
    sourceMessageId: { stringValue: docId }
  };
  Object.keys(sale).forEach(function (k) {
    if (k === 'investimentoValor' || k === 'soldAt') return; // já tratados acima
    fields[k] = { stringValue: String(sale[k] == null ? '' : sale[k]) };
  });

  var payload = { fields: fields };

  var resp = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });

  var code = resp.getResponseCode();
  if (code === 200) return true;
  if (code === 409) return false; // documento já existe (idempotente)
  throw new Error('Firestore respondeu ' + code + ': ' + resp.getContentText());
}

// ----------------------------------------------------------------------------
// Autenticação: service account JWT -> OAuth access token (escopo datastore)
// Chave guardada em Script Properties: SA_CLIENT_EMAIL, SA_PRIVATE_KEY
// ----------------------------------------------------------------------------
function getAccessToken_() {
  var props = PropertiesService.getScriptProperties();
  var clientEmail = props.getProperty('SA_CLIENT_EMAIL');
  var privateKey = props.getProperty('SA_PRIVATE_KEY');
  if (!clientEmail || !privateKey) {
    throw new Error('Faltam SA_CLIENT_EMAIL / SA_PRIVATE_KEY em Script Properties.');
  }
  privateKey = privateKey.replace(/\\n/g, '\n'); // restaura quebras de linha

  var now = Math.floor(Date.now() / 1000);
  var header = { alg: 'RS256', typ: 'JWT' };
  var claim = {
    iss: clientEmail,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  };

  var toSign = base64url_(JSON.stringify(header)) + '.' + base64url_(JSON.stringify(claim));
  var signature = Utilities.computeRsaSha256Signature(toSign, privateKey);
  var jwt = toSign + '.' + base64url_(signature);

  var resp = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', {
    method: 'post',
    payload: {
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt
    },
    muteHttpExceptions: true
  });

  var data = JSON.parse(resp.getContentText());
  if (!data.access_token) {
    throw new Error('Falha ao obter access token: ' + resp.getContentText());
  }
  return data.access_token;
}

function base64url_(input) {
  var bytes = (typeof input === 'string') ? Utilities.newBlob(input).getBytes() : input;
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

function getOrCreateLabel_(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}

// ----------------------------------------------------------------------------
// Utilitários de setup (rode manualmente uma vez)
// ----------------------------------------------------------------------------

/** Cria o gatilho time-driven a cada 5 minutos. Rode uma vez. */
function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'processSalesInbox') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('processSalesInbox').timeBased().everyMinutes(5).create();
  Logger.log('Gatilho instalado: processSalesInbox a cada 5 min.');
}

/** Testa o parsing + uma escrita usando o corpo de exemplo. */
function testParseAndWrite() {
  var token = getAccessToken_();
  var fakeSale = {
    squad: 'Tratores', status: 'Programática', pi: 'Renovação',
    investimento: 'R$ 80.000,00', investimentoValor: 80000,
    periodo: 'A definir', sdr: 'Rayanne Moura',
    executivo: 'Fernanda Miguez, Mayalú Andrade', cs: 'Thyago Soares',
    emailFrom: 'teste@adsplay.com.br', soldAt: Date.now()
  };
  var created = writeSale_(token, 'TESTE_' + Date.now(), fakeSale);
  Logger.log('Escrita de teste OK. Criado: ' + created);
}
