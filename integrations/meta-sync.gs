/**
 * Adsplay Labs TV — sincronização da META do ano (Google Sheets → Firestore).
 *
 * Lê a aba "META 2026" da planilha CONTROLE COMERCIAL (coluna B = mês,
 * C = meta do mês, D = atingido) e grava os valores no payload do card
 * MONTHLY_GOAL, que a TV já exibe. A planilha passa a ser a fonte da verdade:
 * ninguém digita meta no admin.
 *
 * Roda como Google Apps Script na conta que já enxerga a planilha, com um
 * gatilho time-driven. A TV não precisa de conta Google nenhuma — ela só lê o
 * Firestore, como sempre fez. A planilha continua privada.
 *
 * >>> NÃO comite chaves aqui. Os segredos ficam em Script Properties. <<<
 * Veja integrations/README.md para o passo a passo de instalação.
 */

// ----------------------------------------------------------------------------
// Configuração (valores não-secretos podem ficar aqui)
// ----------------------------------------------------------------------------
var PROJECT_ID = 'ai-studio-applet-webapp-a4037';
var DATABASE_ID = 'ai-studio-6747962b-4319-4fcd-b642-b54dbe551a9d';

var SPREADSHEET_ID = '1fDxz6iSZwOJrVjB0RY72dnm_hre-cmPNHXa1H22xVAM';

// A aba é derivada do ano para o script virar sozinho em 1º de janeiro.
// Se a aba de um ano novo ainda não existir, o script avisa e não grava nada.
function sheetNameForYear_(year) {
  return 'META ' + year;
}

// Layout da aba, conferido em META 2026:
//   linha 1  em branco
//   linha 2  cabeçalho (Mês | PROG + TRIGGER + PIXEL | ATINGIDO | ...)
//   linhas 3..14  Janeiro..Dezembro
//   linha 15 TOTAL  <- precisa ficar de fora
var FIRST_DATA_ROW = 3;
var COL_MONTH = 2;   // B
var COL_TARGET = 3;  // C
var COL_CURRENT = 4; // D

var MONTH_NAMES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
                   'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

// ----------------------------------------------------------------------------
// Ponto de entrada — agende esta função no gatilho time-driven (a cada 1h).
// ----------------------------------------------------------------------------
function syncMetaToTv() {
  var year = new Date().getFullYear();
  var months = readMonthsFromSheet_(year);

  if (!months.length) {
    Logger.log('Nenhum mês lido na aba ' + sheetNameForYear_(year) + '. Nada gravado.');
    return;
  }

  var mediaId = requiredProperty_('MONTHLY_GOAL_MEDIA_ID');
  var token = getAccessToken_();
  patchGoalPayload_(token, mediaId, year, months);

  Logger.log('META sincronizada: ' + months.length + ' meses de ' + year +
             ' → media/' + mediaId);
}

// ----------------------------------------------------------------------------
// Leitura da planilha
// ----------------------------------------------------------------------------
function readMonthsFromSheet_(year) {
  var name = sheetNameForYear_(year);
  var sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(name);
  if (!sheet) {
    throw new Error('Aba "' + name + '" não encontrada na planilha. ' +
                    'Crie a aba do ano novo com o mesmo layout da anterior.');
  }

  var lastRow = sheet.getLastRow();
  if (lastRow < FIRST_DATA_ROW) return [];

  var rows = sheet.getRange(FIRST_DATA_ROW, COL_MONTH,
                            lastRow - FIRST_DATA_ROW + 1,
                            COL_CURRENT - COL_MONTH + 1).getValues();

  var months = [];
  for (var i = 0; i < rows.length; i++) {
    var monthNumber = monthNumberFrom_(rows[i][0]);
    if (!monthNumber) continue; // TOTAL, linhas vazias e qualquer rodapé

    var target = toNumber_(rows[i][1]);
    var current = toNumber_(rows[i][2]);

    // Mês sem meta ainda não foi planejado: fora, senão a TV mostra 0% ou
    // divide por zero.
    if (target <= 0) continue;

    months.push({ month: monthNumber, target: target, current: current });
  }

  // O card ordena por mês e trata o último como "mês atual", então a ordem
  // importa. getValues() já devolve na ordem da planilha, mas não custa.
  months.sort(function (a, b) { return a.month - b.month; });
  return months;
}

// Aceita "Janeiro", "JANEIRO", " janeiro " e também o número 1.
function monthNumberFrom_(cell) {
  if (cell === null || cell === undefined) return 0;

  if (typeof cell === 'number' && cell >= 1 && cell <= 12) {
    return Math.floor(cell);
  }

  var text = String(cell).trim().toLowerCase();
  if (!text) return 0;

  for (var i = 0; i < MONTH_NAMES.length; i++) {
    if (text === MONTH_NAMES[i]) return i + 1;
  }
  return 0;
}

// As células vêm como número quando são números; a tolerância a texto é para o
// caso de alguém colar um valor formatado ("R$ 6.200.000,00" ou "R$ 6,200,000").
function toNumber_(cell) {
  if (typeof cell === 'number') return isNaN(cell) ? 0 : cell;
  if (cell === null || cell === undefined) return 0;

  var text = String(cell).replace(/[R$\s ]/g, '');
  if (!text) return 0;

  var lastComma = text.lastIndexOf(',');
  var lastDot = text.lastIndexOf('.');
  if (lastComma > lastDot) {
    // formato pt-BR: 6.200.000,00 — ponto separa milhar, vírgula decide decimal
    text = text.replace(/\./g, '').replace(',', '.');
  } else {
    // formato en-US: 6,200,000.00 — vírgula separa milhar
    text = text.replace(/,/g, '');
  }

  var n = parseFloat(text);
  return isNaN(n) ? 0 : n;
}

// ----------------------------------------------------------------------------
// Escrita no Firestore
// ----------------------------------------------------------------------------

/**
 * Atualiza SOMENTE payload.months e payload.year do documento da mídia.
 *
 * O updateMask com caminho aninhado preserva os outros campos do payload
 * (showOnlyPercentage, etc.) e os campos de topo (title, type, company) — por
 * isso não usamos um PATCH do documento inteiro, que apagaria tudo o que não
 * fosse enviado.
 */
function patchGoalPayload_(token, mediaId, year, months) {
  var url = 'https://firestore.googleapis.com/v1/projects/' + PROJECT_ID +
            '/databases/' + encodeURIComponent(DATABASE_ID) +
            '/documents/media/' + encodeURIComponent(mediaId) +
            '?updateMask.fieldPaths=payload.months' +
            '&updateMask.fieldPaths=payload.year';

  var monthValues = months.map(function (m) {
    return {
      mapValue: {
        fields: {
          month: { integerValue: String(m.month) },
          target: { doubleValue: m.target },
          current: { doubleValue: m.current }
        }
      }
    };
  });

  var body = {
    fields: {
      payload: {
        mapValue: {
          fields: {
            year: { integerValue: String(year) },
            months: { arrayValue: { values: monthValues } }
          }
        }
      }
    }
  };

  var res = UrlFetchApp.fetch(url, {
    method: 'patch',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });

  var code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('Firestore respondeu ' + code + ': ' + res.getContentText());
  }
}

// ----------------------------------------------------------------------------
// Service account (mesma do sales-ingestion.gs — pode reaproveitar a chave)
// ----------------------------------------------------------------------------
/**
 * Credencial da service account.
 *
 * Aceita duas formas, nesta ordem:
 *  1. SA_JSON — o arquivo .json do Google Cloud colado inteiro, sem editar.
 *     Preferida: evita o erro mais comum, que é estragar as quebras de linha
 *     da chave privada ao copiar o campo na mão.
 *  2. SA_CLIENT_EMAIL + SA_PRIVATE_KEY — os dois campos separados, como no
 *     sales-ingestion.gs. Mantida para quem já configurou assim.
 */
function serviceAccount_() {
  var raw = PropertiesService.getScriptProperties().getProperty('SA_JSON');
  if (raw) {
    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      throw new Error('SA_JSON não é um JSON válido. Cole o conteúdo inteiro do ' +
                      'arquivo baixado do Google Cloud, da primeira { até a última }.');
    }
    if (!parsed.client_email || !parsed.private_key) {
      throw new Error('SA_JSON não tem client_email e private_key. Confira se o ' +
                      'arquivo colado é mesmo a chave da conta de serviço.');
    }
    // JSON.parse já transforma os \n escapados em quebras reais.
    return { email: parsed.client_email, key: parsed.private_key };
  }
  return {
    email: requiredProperty_('SA_CLIENT_EMAIL'),
    key: requiredProperty_('SA_PRIVATE_KEY').replace(/\\n/g, '\n')
  };
}

function getAccessToken_() {
  var sa = serviceAccount_();
  var clientEmail = sa.email;
  var privateKey = sa.key;

  var now = Math.floor(Date.now() / 1000);
  var header = { alg: 'RS256', typ: 'JWT' };
  var claim = {
    iss: clientEmail,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    exp: now + 3600,
    iat: now
  };

  var toSign = base64url_(JSON.stringify(header)) + '.' + base64url_(JSON.stringify(claim));
  var signature = Utilities.computeRsaSha256Signature(toSign, privateKey);
  var jwt = toSign + '.' + Utilities.base64EncodeWebSafe(signature).replace(/=+$/, '');

  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', {
    method: 'post',
    payload: {
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt
    },
    muteHttpExceptions: true
  });

  var code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('Falha ao obter token (' + code + '): ' + res.getContentText());
  }
  return JSON.parse(res.getContentText()).access_token;
}

function base64url_(text) {
  return Utilities.base64EncodeWebSafe(Utilities.newBlob(text).getBytes()).replace(/=+$/, '');
}

function requiredProperty_(name) {
  var value = PropertiesService.getScriptProperties().getProperty(name);
  if (!value) {
    throw new Error('Script Property ausente: ' + name +
                    '. Dica: em vez de SA_CLIENT_EMAIL e SA_PRIVATE_KEY, dá para ' +
                    'colar o arquivo .json inteiro numa propriedade chamada SA_JSON. ' +
                    'Veja integrations/README.md.');
  }
  return value;
}

// ----------------------------------------------------------------------------
// Conferência manual — rode uma vez antes de criar o gatilho.
// Mostra o que SERIA gravado, sem escrever nada no Firestore.
// ----------------------------------------------------------------------------
function dryRunMeta() {
  var year = new Date().getFullYear();
  var months = readMonthsFromSheet_(year);
  Logger.log('Aba: ' + sheetNameForYear_(year) + ' — ' + months.length + ' meses');
  months.forEach(function (m) {
    var pct = m.target > 0 ? Math.round((m.current / m.target) * 100) : 0;
    Logger.log('  ' + MONTH_NAMES[m.month - 1] + ': meta ' + m.target +
               ' | atingido ' + m.current + ' | ' + pct + '%');
  });
}
