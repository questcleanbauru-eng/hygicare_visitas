import { JWT } from 'google-auth-library';

const SPREADSHEET_ID = '1rW2cl0V-HWNnYWHsRTgtEv9dvR2PEIL0X92eBGAIrzQ';
const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';

// O client cacheia o access token internamente (renova perto de expirar),
// então mantê-lo em escopo de módulo dá cache "de graça" entre invocações
// quentes da function — sem precisar reautenticar a cada request.
let _authClient = null;
function getAuthClient() {
    if (_authClient) return _authClient;
    const raw = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
    if (!raw) throw new Error('GOOGLE_SERVICE_ACCOUNT_KEY não configurada.');
    const key = JSON.parse(raw);
    _authClient = new JWT({
        email: key.client_email,
        key: key.private_key,
        scopes: ['https://www.googleapis.com/auth/spreadsheets']
    });
    return _authClient;
}

// Retry com backoff só pra 429 (cota do Sheets, geralmente uma rajada curta
// de poucos segundos) — outros erros (4xx de verdade, 5xx do Google) falham
// na hora, retry não ajuda neles. Uma resposta rejeitada por cota nunca
// chega a processar a escrita/leitura do outro lado, então repetir é seguro
// mesmo pra updateRow/appendRow/deleteRow (não duplica nem perde nada).
const SHEETS_RETRY_MAX = 3;
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function sheetsFetch(path, options = {}, attempt = 0) {
    const client = getAuthClient();
    const { token } = await client.getAccessToken();
    const res = await fetch(`${SHEETS_API}/${SPREADSHEET_ID}${path}`, {
        ...options,
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            ...(options.headers || {})
        }
    });
    if (!res.ok) {
        if (res.status === 429 && attempt < SHEETS_RETRY_MAX) {
            // Backoff exponencial com jitter: ~0.4-0.7s, ~0.8-1.1s, ~1.6-1.9s.
            await sleep(400 * (2 ** attempt) + Math.random() * 300);
            return sheetsFetch(path, options, attempt + 1);
        }
        const body = await res.text().catch(() => '');
        // Log cru só no servidor (Vercel captura via console.error) — o texto
        // que chega no cliente não deve expor detalhes internos da API do
        // Sheets (ex.: nomes de aba, estrutura de erro do Google).
        console.error(`Sheets API ${res.status}:`, body.slice(0, 500));
        // "transient" marca pro front que é uma falha passageira da infra
        // (rate limit já esgotou as retentativas, ou um erro do próprio
        // Google) — não um erro de validação/regra de negócio. Propagada até
        // a resposta da API (ver api/backend.js), deixa o attemptOrQueue
        // tratar isso igual a ficar sem conexão: salva local e reenvia
        // sozinho depois, em vez de só mostrar o erro e perder o que a
        // pessoa preencheu se ela não tentar de novo na hora.
        const err = new Error(res.status === 429
            ? 'Limite de requisições da planilha atingido. Tente novamente em instantes.'
            : 'Erro ao acessar a planilha. Tente novamente.');
        err.transient = true;
        throw err;
    }
    return res.json();
}

function encodeRange(range) {
    return encodeURIComponent(range);
}

function colToLetter(n) {
    let s = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        s = String.fromCharCode(65 + rem) + s;
        n = Math.floor((n - 1) / 26);
    }
    return s;
}

// ── Leitura ──────────────────────────────────────────────────────────────

export async function getSheetValues(sheetName) {
    const data = await sheetsFetch(`/values/${encodeRange(sheetName)}`);
    return data.values || [];
}

export async function getHeaders(sheetName) {
    const data = await sheetsFetch(`/values/${encodeRange(sheetName + '!1:1')}`);
    return (data.values && data.values[0]) || [];
}

function valuesToObjects(values) {
    if (!values || values.length <= 1) return [];
    const headers = values[0];
    return values.slice(1).map((row) => {
        const obj = {};
        headers.forEach((header, i) => { obj[header] = row[i] !== undefined ? row[i] : ''; });
        return obj;
    });
}

export async function getSheetObjects(sheetName) {
    const values = await getSheetValues(sheetName);
    return valuesToObjects(values);
}

// Junta getHeaders + getSheetObjects numa unica chamada (values/{sheet} ja
// inclui a linha de cabecalho) — usado onde os dois eram lidos separadamente.
export async function getSheetWithHeaders(sheetName) {
    const values = await getSheetValues(sheetName);
    return { headers: values[0] || [], rows: valuesToObjects(values) };
}

// Lê varias abas numa unica chamada à API (values:batchGet) — evita estourar
// a quota de "read requests per minute" quando uma acao precisa combinar
// dados de varias abas (ex.: form data, admin).
export async function batchGetSheetObjects(sheetNames) {
    const query = sheetNames.map((name) => `ranges=${encodeRange(name)}`).join('&');
    const data = await sheetsFetch(`/values:batchGet?${query}`);
    const ranges = data.valueRanges || [];
    const result = {};
    sheetNames.forEach((name, i) => { result[name] = valuesToObjects((ranges[i] || {}).values); });
    return result;
}

export async function getSingleColumnValues(sheetName, header) {
    const rows = await getSheetObjects(sheetName);
    return rows.map((row) => row[header]).filter(Boolean);
}

export async function getSingleColumnValuesSafe(sheetName, header) {
    try { return await getSingleColumnValues(sheetName, header); } catch (e) { return []; }
}

// ── Escrita ──────────────────────────────────────────────────────────────

// valueInputOption=USER_ENTERED faz o Sheets interpretar célula começando com
// =/+/-/@ como fórmula — sem isso, um Cliente/Observação com esse prefixo
// (digitado por qualquer vendedor) rodaria como fórmula pra quem abrir a
// planilha direto. Prefixo ' é a forma nativa do Sheets de forçar texto
// literal (o apóstrofo em si não fica salvo, só marca "não avaliar").
function sanitizeRowValues(rowValues) {
    return rowValues.map((v) => (typeof v === 'string' && /^[=+\-@]/.test(v)) ? `'${v}` : v);
}

export async function appendRow(sheetName, rowValues) {
    await sheetsFetch(
        `/values/${encodeRange(sheetName)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
        { method: 'POST', body: JSON.stringify({ values: [sanitizeRowValues(rowValues)] }) }
    );
}

// Mesma coisa que appendRow, mas manda VÁRIAS linhas num único POST — usado
// pela importação do Radar de Clientes, onde escrever uma linha por vez
// (uma chamada de API cada) estouraria a quota de escrita do Sheets (60
// requisições/100s) num arquivo com centenas/milhares de linhas.
export async function appendRows(sheetName, rowsOfValues) {
    if (!rowsOfValues.length) return;
    await sheetsFetch(
        `/values/${encodeRange(sheetName)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
        { method: 'POST', body: JSON.stringify({ values: rowsOfValues.map(sanitizeRowValues) }) }
    );
}

// rowNumber é 1-based e já inclui o deslocamento do cabeçalho
// (ex.: primeira linha de dados = rowNumber 2), igual ao `rowIndex + 2` do api.gs.
export async function updateRow(sheetName, rowNumber, rowValues) {
    const lastCol = colToLetter(rowValues.length);
    const range = `${sheetName}!A${rowNumber}:${lastCol}${rowNumber}`;
    await sheetsFetch(
        `/values/${encodeRange(range)}?valueInputOption=USER_ENTERED`,
        { method: 'PUT', body: JSON.stringify({ values: [sanitizeRowValues(rowValues)] }) }
    );
}

// Atualiza VÁRIAS linhas já existentes num único POST (values:batchUpdate —
// distinto do :batchUpdate de estrutura usado por createSheet/deleteRow).
// `updates` é [{ rowNumber, rowValues }, ...]. Mesma motivação de
// appendRows: a importação do Radar pode precisar atualizar centenas de
// linhas existentes (CNPJ já cadastrado, campo informativo mudou) sem
// gastar uma requisição de escrita por linha.
export async function batchUpdateRows(sheetName, updates) {
    if (!updates.length) return;
    const data = updates.map(({ rowNumber, rowValues }) => {
        const lastCol = colToLetter(rowValues.length);
        return {
            range: `${sheetName}!A${rowNumber}:${lastCol}${rowNumber}`,
            values: [sanitizeRowValues(rowValues)]
        };
    });
    await sheetsFetch(
        '/values:batchUpdate',
        { method: 'POST', body: JSON.stringify({ valueInputOption: 'USER_ENTERED', data }) }
    );
}

export async function updateCell(sheetName, rowNumber, colNumber, value) {
    const range = `${sheetName}!${colToLetter(colNumber)}${rowNumber}`;
    await sheetsFetch(
        `/values/${encodeRange(range)}?valueInputOption=USER_ENTERED`,
        { method: 'PUT', body: JSON.stringify({ values: [[value]] }) }
    );
}

export async function clearAndWriteColumn(sheetName, headerLabel, values) {
    await sheetsFetch(`/values/${encodeRange(sheetName)}:clear`, { method: 'POST', body: '{}' });
    const rows = [[headerLabel], ...values.filter(Boolean).map((v) => [v])];
    await sheetsFetch(
        `/values/${encodeRange(sheetName + '!A1')}?valueInputOption=USER_ENTERED`,
        { method: 'PUT', body: JSON.stringify({ values: rows }) }
    );
}

export async function appendKeyValue(sheetName, row) {
    await appendRow(sheetName, row);
}

// ── Metadados (existência/criação de aba) ────────────────────────────────

// Chamado por ~10 pontos diferentes do app (ensureSheet do Radar, agendamentos,
// config, etc.) — sem cache, cada chamada era um request cheio de metadados
// da planilha inteira, mesmo pra checar 1 nome. Cache curto e compartilhado
// (não por-usuário) porque a lista de abas muda raríssimo — só quando
// alguém cria uma aba nova (ver createSheet, que já invalida na hora).
export async function sheetExists(sheetName) {
    const meta = await withCache('sheet_meta', 120, () => sheetsFetch('?fields=sheets.properties.title'));
    return (meta.sheets || []).some((s) => s.properties.title === sheetName);
}

export async function createSheet(sheetName) {
    await sheetsFetch(':batchUpdate', {
        method: 'POST',
        body: JSON.stringify({ requests: [{ addSheet: { properties: { title: sheetName } } }] })
    });
    clearCacheKeys(['sheet_meta']);
}

export async function getSheetGid(sheetName) {
    const meta = await sheetsFetch('?fields=sheets.properties');
    const sheet = (meta.sheets || []).find((s) => s.properties.title === sheetName);
    if (!sheet) throw new Error(`Aba "${sheetName}" não encontrada.`);
    return sheet.properties.sheetId;
}

// Esconde uma coluna (visualmente, no Sheets — o dado continua lá pro app
// ler normalmente) pelo nome do cabeçalho. Usado em colunas sensíveis
// (ex.: CNPJ da Base de Clientes) que precisam existir pro app cruzar dados
// mas não devem ficar visíveis de cara pra quem abre a planilha direto.
// Idempotente: reesconder uma coluna já escondida não dá erro.
export async function hideColumn(sheetName, headerLabel) {
    const headers = await getHeaders(sheetName);
    const colIndex = headers.indexOf(headerLabel);
    if (colIndex === -1) return;
    const sheetId = await getSheetGid(sheetName);
    await sheetsFetch(':batchUpdate', {
        method: 'POST',
        body: JSON.stringify({
            requests: [{
                updateDimensionProperties: {
                    range: { sheetId, dimension: 'COLUMNS', startIndex: colIndex, endIndex: colIndex + 1 },
                    properties: { hiddenByUser: true },
                    fields: 'hiddenByUser'
                }
            }]
        })
    });
}

// rowNumber é 1-based e ja inclui o deslocamento do cabecalho (igual updateRow).
// A API do Sheets so permite apagar linha via batchUpdate (values.* nao tem
// "delete row"), usando indices 0-based [startIndex, endIndex).
export async function deleteRow(sheetName, rowNumber) {
    const sheetId = await getSheetGid(sheetName);
    await sheetsFetch(':batchUpdate', {
        method: 'POST',
        body: JSON.stringify({
            requests: [{
                deleteDimension: {
                    range: { sheetId, dimension: 'ROWS', startIndex: rowNumber - 1, endIndex: rowNumber }
                }
            }]
        })
    });
}

// Apaga várias linhas num único batchUpdate. Ordena do fim pro começo:
// os deleteDimension da mesma request são aplicados em sequência e cada um
// desloca as linhas abaixo dele — apagando de baixo pra cima, os índices
// das linhas ainda não apagadas continuam válidos.
export async function deleteRows(sheetName, rowNumbers) {
    const uniq = Array.from(new Set((rowNumbers || []).map(Number).filter((n) => n >= 2))).sort((a, b) => b - a);
    if (!uniq.length) return;
    const sheetId = await getSheetGid(sheetName);
    await sheetsFetch(':batchUpdate', {
        method: 'POST',
        body: JSON.stringify({
            requests: uniq.map((rowNumber) => ({
                deleteDimension: {
                    range: { sheetId, dimension: 'ROWS', startIndex: rowNumber - 1, endIndex: rowNumber }
                }
            }))
        })
    });
}

// ── Cache em memória (best-effort, por invocação quente da function) ─────

const _cache = new Map();
// Promises em andamento por chave — sem isso, duas chamadas concorrentes
// pra mesma chave (comum: uma tela que dispara vários Promise.all que leem
// as mesmas abas) viam as duas o cache "frio" e disparavam a MESMA leitura
// na planilha em dobro (ou mais), contribuindo pra estourar a cota de
// requisições do Sheets. Aqui a segunda chamada só espera a primeira
// terminar, em vez de refazer o trabalho.
const _pending = new Map();

export async function withCache(key, ttlSec, fn) {
    const hit = _cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value;
    const inFlight = _pending.get(key);
    if (inFlight) return inFlight;
    const promise = (async () => {
        try {
            const value = await fn();
            _cache.set(key, { value, expiresAt: Date.now() + ttlSec * 1000 });
            return value;
        } finally {
            _pending.delete(key);
        }
    })();
    _pending.set(key, promise);
    return promise;
}

// Espiar / semear o cache sem disparar leitura — usado quando uma leitura
// em lote (batchGet) já trouxe abas que outras ações leem separadas, pra
// essas ações acharem o dado pronto em vez de ler a planilha de novo.
export function lerDoCache(key) {
    const hit = _cache.get(key);
    return hit && hit.expiresAt > Date.now() ? hit.value : undefined;
}
export function gravarNoCache(key, value, ttlSec) {
    _cache.set(key, { value, expiresAt: Date.now() + ttlSec * 1000 });
}

// Abas "grandes" que várias ações leem (Início, listas de Visitas,
// Propostas e Funil). Lê numa chamada só (values:batchGet) apenas as que
// ainda não estão no cache e deixa cada uma guardada na mesma chave que as
// ações das listas usam — assim, logo depois do Início, abrir Visitas /
// Propostas / Funil não volta a ler a planilha (cada leitura conta na cota
// por minuto do Sheets, dividida pelo app inteiro).
const ABAS_COMPARTILHADAS = {
    Visitas: { chave: 'visitas_sheet_raw', formato: 'objetos' },
    Propostas: { chave: 'propostas_sheet_raw', formato: 'objetos' },
    Funil: { chave: 'funil_sheet_raw', formato: 'comCabecalho' }
};
export async function lerAbasCompartilhadas(nomes, ttlSec = 60) {
    const out = {};
    const faltando = [];
    nomes.forEach((n) => {
        const v = lerDoCache(ABAS_COMPARTILHADAS[n].chave);
        if (v !== undefined) out[n] = v; else faltando.push(n);
    });
    if (faltando.length) {
        const query = faltando.map((name) => `ranges=${encodeRange(name)}`).join('&');
        const data = await sheetsFetch(`/values:batchGet?${query}`);
        const ranges = data.valueRanges || [];
        faltando.forEach((n, i) => {
            const values = (ranges[i] || {}).values || [];
            const cfg = ABAS_COMPARTILHADAS[n];
            const v = cfg.formato === 'comCabecalho' ? { headers: values[0] || [], rows: valuesToObjects(values) } : valuesToObjects(values);
            gravarNoCache(cfg.chave, v, ttlSec);
            out[n] = v;
        });
    }
    return out;
}

export function clearCacheKeys(keys) {
    keys.forEach((k) => _cache.delete(k));
}

// Limpa TODAS as entradas cujo prefixo bate — usado depois de um write pra
// invalidar cache de outros usuários (ex.: gerente/admin com dashboard já
// cacheado) além do próprio autor, já que clearCacheKeys só alcança as
// chaves exatas passadas (tipicamente só as do próprio e-mail do writer).
export function clearCacheByPrefix(prefixes) {
    const list = Array.isArray(prefixes) ? prefixes : [prefixes];
    for (const key of _cache.keys()) {
        if (list.some((p) => key.indexOf(p) === 0)) _cache.delete(key);
    }
}

export { SPREADSHEET_ID };
