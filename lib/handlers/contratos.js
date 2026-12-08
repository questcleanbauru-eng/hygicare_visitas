import { getSheetObjects, getHeaders, getSheetWithHeaders, appendRow, updateRow, deleteRow, withCache, clearCacheByPrefix } from '../sheets.js';
import { verifyUser, ensureAdmin, formatDate, formatDateFromInput, userOwnsRow, resolveCreateId, ensureTextLength } from '../common.js';
import { ensureCanDelete, ensureCanCreateProposalFunil } from './config.js';
import { logAudit } from '../audit.js';
import { uploadToDrive, downloadFromDrive, driveIdFromUrl, CONTRATOS_FOLDER_ID } from '../drive.js';
import LEGACY_CONTRATOS from '../data/contratos-legacy.js';

const CONTRATO_MIME_EXT = {
    'application/pdf': 'pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/msword': 'doc'
};

// Sobe o PDF/Word do contrato pra pasta "CONTRATOS APP" no Drive e devolve o
// link de visualização — que vai pro campo Anexo, igual a um link colado.
export async function handleUploadContratoPdf(payload) {
    await verifyUser(payload.user);
    const dataUrl = payload.pdf || payload.dataUrl || '';
    if (!dataUrl) throw new Error('Nenhum arquivo recebido.');
    const mime = (String(dataUrl).match(/^data:([^;,]+);base64,/) || [])[1] || '';
    const ext = CONTRATO_MIME_EXT[mime];
    if (!ext) throw new Error('Formato não suportado — envie PDF ou Word (.docx).');
    const cliente = String(payload.cliente || '').trim().replace(/[\\/:*?"<>|]/g, '-');
    const stamp = new Date().toISOString().slice(0, 10);
    const nome = `Contrato - ${cliente || 'cliente'} - ${stamp}.${ext}`;
    const up = await uploadToDrive({ folderId: CONTRATOS_FOLDER_ID, name: nome, dataUrl, kind: 'documento' });
    return { status: 'success', anexo: up.viewUrl, fileId: up.id };
}

// Entrega os bytes do anexo pro navegador em vez de linkar direto pro
// drive.google.com — no celular, o app do Drive às vezes mostra "sem
// permissão" mesmo num arquivo já público (bug do app, não da nossa
// configuração). Só baixa um id que realmente aparece num contrato que
// esse usuário pode ver (mesmo filtro de permissão do getContratos) —
// senão viraria um jeito de baixar qualquer arquivo da conta do Drive só
// por saber o id.
export async function handleGetContratoAnexoArquivo(payload) {
    const user = await verifyUser(payload.user);
    const fileId = driveIdFromUrl(payload.url);
    if (!fileId) return { status: 'error', message: 'Link não é um arquivo do Drive.' };

    const rows = await readContratoRows(user);
    const pertence = rows.some((c) =>
        driveIdFromUrl(c.anexo) === fileId || (c.anexos || []).some((a) => driveIdFromUrl(a.url) === fileId));
    if (!pertence) return { status: 'error', message: 'Anexo não encontrado.' };

    const { mime, base64 } = await downloadFromDrive(fileId);
    return { status: 'success', dataUrl: `data:${mime};base64,${base64}` };
}

// Coluna "Pausado" pode não existir ainda em planilhas criadas antes desse
// campo — garante ela sem tocar nas linhas existentes, mesmo padrão usado em
// manutencao.js/relatorioTecnico.js pra colunas novas.
async function ensureContratosSheet() {
    await withCache('ct_headers_ensured', 600, async () => {
        const headers = await getHeaders('Contratos');
        const missing = ['Pausado', 'Unidade', 'Anexos', 'Renovacoes'].filter((h) => !headers.includes(h));
        if (missing.length) {
            await updateRow('Contratos', 1, [...headers, ...missing]);
        }
        return true;
    });
}

// "Outros anexos" — complementa o campo Anexo (singular, o contrato
// principal) com uma lista de documentos extra (aditivos, comprovantes...).
// Guardado como JSON num cell só, mesmo padrão já usado em DadosCarta/
// ItensTabela (manutencao.js) — aceita tanto a string crua da planilha
// quanto o array já pronto que vem no payload do front.
function sanitizeAnexos(value) {
    let arr = value;
    if (typeof arr === 'string') {
        try { arr = JSON.parse(arr || '[]'); } catch (e) { arr = []; }
    }
    if (!Array.isArray(arr)) return [];
    return arr
        .filter((a) => a && typeof a === 'object' && /^https?:\/\//i.test(String(a.url || '')))
        // origem/data/hash: só preenchidos quando o anexo chega pelo link de
        // comodato ("via Kadu") — servem pra mostrar a origem e evitar anexar
        // o mesmo arquivo duas vezes. Anexos antigos continuam só nome+url.
        .map((a) => {
            const o = { nome: String(a.nome || 'Anexo').slice(0, 200), url: String(a.url) };
            if (a.origem) o.origem = String(a.origem).slice(0, 80);
            if (a.data) o.data = String(a.data).slice(0, 20);
            if (a.hash) o.hash = String(a.hash).slice(0, 80);
            return o;
        })
        .slice(0, 30);
}

// Histórico de renovação — toda vez que a data de Fim de um contrato já
// preenchido muda pra outra data (não a primeira vez que é preenchida),
// registra "de → para" aqui. Mesmo padrão JSON-num-cell de sanitizeAnexos;
// só é escrito pelo próprio handleUpdateContrato, nunca pelo payload do
// front direto (evita alguém forjar um histórico).
function sanitizeRenovacoes(value) {
    let arr = value;
    if (typeof arr === 'string') {
        try { arr = JSON.parse(arr || '[]'); } catch (e) { arr = []; }
    }
    if (!Array.isArray(arr)) return [];
    return arr
        .filter((r) => r && typeof r === 'object' && r.de && r.para)
        .map((r) => ({ de: String(r.de), para: String(r.para), data: String(r.data || ''), usuario: String(r.usuario || '').slice(0, 100) }))
        .slice(-20);
}

function findKey(headers, candidates) {
    const lower = headers.map((h) => String(h).trim().toLowerCase());
    for (const c of candidates) {
        const idx = lower.indexOf(c.toLowerCase().trim());
        if (idx > -1) return headers[idx];
    }
    return null;
}

// Contratos não tem coluna Gerência (ao contrário de Visitas/Propostas/Funil),
// então Gerente enxerga tudo igual Admin — só Vendedor fica restrito ao próprio nome.
function filterContratosByUser(items, user) {
    const profile = String(user.profile || '').trim().toLowerCase();
    if (profile === 'admin' || profile === 'gerente') return items;
    const userName = String(user.name || '').trim().toLowerCase();
    return items.filter((item) => String(item.vendedor || '').trim().toLowerCase() === userName);
}

export async function readContratoRows(user) {
    // Compartilhado (não por-usuário) — mesmo motivo do Funil/Agendamentos:
    // quem chama isso envolvia a função inteira num cache por-email, e a
    // leitura da planilha em si nunca era compartilhada entre vendedores.
    const { headers, rows } = await withCache('contratos_sheet_raw', 60, () => getSheetWithHeaders('Contratos'));
    if (!headers.length) return [];

    const key = {
        id: findKey(headers, ['Id', 'ID']),
        ativo: findKey(headers, ['Ativo', 'ATIVO']),
        data: findKey(headers, ['Data', 'DATA']),
        vend: findKey(headers, ['Vendedor', 'VENDEDOR']),
        cli: findKey(headers, ['Cliente', 'CLIENTE']),
        cid: findKey(headers, ['Cidade', 'CIDADE']),
        uni: findKey(headers, ['Unidade', 'UNIDADE']),
        assin: findKey(headers, ['Assinado', 'ASSINADO']),
        inicio: findKey(headers, ['Inicio', 'INICIO', 'Início']),
        fim: findKey(headers, ['Fim', 'FIM']),
        anexo: findKey(headers, ['Anexo', 'ANEXO']),
        anexos: findKey(headers, ['Anexos', 'ANEXOS']),
        renovacoes: findKey(headers, ['Renovacoes', 'RENOVACOES', 'Renovações']),
        aviso: findKey(headers, ['EnviarAviso', 'ENVIARAVISO', 'Enviar Aviso']),
        obs: findKey(headers, ['Obs', 'OBS']),
        pausado: findKey(headers, ['Pausado', 'PAUSADO'])
    };

    const v = (row, k) => (k ? (row[k] ?? '') : '');
    const s = (row, k) => String(v(row, k) || '');

    const parsed = rows.map((row) => ({
        id: s(row, key.id),
        ativo: s(row, key.ativo) || 'Sim',
        data: s(row, key.data),
        vendedor: s(row, key.vend),
        cliente: s(row, key.cli),
        cidade: s(row, key.cid),
        unidade: s(row, key.uni),
        assinado: s(row, key.assin),
        inicio: s(row, key.inicio),
        fim: s(row, key.fim),
        anexo: s(row, key.anexo),
        anexos: sanitizeAnexos(s(row, key.anexos)),
        renovacoes: sanitizeRenovacoes(s(row, key.renovacoes)),
        enviarAviso: s(row, key.aviso) || 'Sim',
        obs: s(row, key.obs),
        pausado: s(row, key.pausado) || 'Nao'
    }));

    return filterContratosByUser(parsed, user);
}

function buildContratoRowData(headers, fields) {
    return headers.map((h) => {
        const lh = h.toLowerCase().trim();
        const matchKey = Object.keys(fields).find((k) => k.toLowerCase().trim() === lh);
        return matchKey !== undefined ? fields[matchKey] : '';
    });
}

export async function handleGetContratos(payload) {
    const user = await verifyUser(payload.user);
    const rows = await withCache('ct_' + user.email, 180, () => readContratoRows(user));
    return { status: 'success', contratos: rows };
}

export async function handleGetContratoById(payload) {
    const user = await verifyUser(payload.user);
    const id = String(payload.id || '').trim();
    const rows = await withCache('ct_' + user.email, 180, () => readContratoRows(user));
    const found = rows.find((r) => String(r.id) === id);
    if (!found) throw new Error('Contrato não encontrado.');
    return { status: 'success', contrato: found };
}

export async function handleCreateContrato(payload) {
    const user = await ensureCanCreateProposalFunil(payload.user);
    if (!payload.cliente) throw new Error('Cliente é obrigatório.');
    ensureTextLength(payload.obs, 'Observações');

    await ensureContratosSheet();
    const headers = await getHeaders('Contratos');
    // ID por timestamp evita colisão entre dois contratos criados ao mesmo
    // tempo por usuários diferentes (Sheets API não tem escrita atômica).
    const id = resolveCreateId(payload);
    if (payload._queueRetry) {
        const dup = (await readContratoRows(user)).find((r) => String(r.id) === String(id));
        if (dup) return { status: 'success', contrato: dup };
    }

    const fields = {
        'Id': id,
        'Ativo': payload.ativo || 'Sim',
        'Data': formatDate(new Date()),
        'Vendedor': payload.vendedor || user.name,
        'Cliente': payload.cliente,
        'Cidade': payload.cidade || '',
        'Unidade': payload.unidade || '',
        'Assinado': payload.assinado || 'Nao',
        'Inicio': payload.inicio ? formatDateFromInput(payload.inicio) : '',
        'Fim': payload.fim ? formatDateFromInput(payload.fim) : '',
        'Anexo': payload.anexo || '',
        'Anexos': JSON.stringify(sanitizeAnexos(payload.anexos)),
        'Renovacoes': '[]',
        'EnviarAviso': payload.enviarAviso || 'Sim',
        'Obs': payload.obs || '',
        'Pausado': payload.pausado || 'Nao'
    };

    await appendRow('Contratos', buildContratoRowData(headers, fields));
    clearCacheByPrefix(['ct_', 'contratos_sheet_raw']);
    await logAudit(user, 'criou', 'contrato', id, payload.cliente);
    return {
        status: 'success',
        contrato: {
            id: String(id), ativo: fields.Ativo, data: fields.Data, vendedor: fields.Vendedor,
            cliente: fields.Cliente, cidade: fields.Cidade, unidade: fields.Unidade, assinado: fields.Assinado,
            inicio: fields.Inicio, fim: fields.Fim, anexo: fields.Anexo, anexos: sanitizeAnexos(fields.Anexos),
            renovacoes: [], enviarAviso: fields.EnviarAviso, obs: fields.Obs, pausado: fields.Pausado
        }
    };
}

export async function handleUpdateContrato(payload) {
    const user = await verifyUser(payload.user);
    const id = String(payload.id || '').trim();

    await ensureContratosSheet();
    const headers = await getHeaders('Contratos');
    const rows = await getSheetObjects('Contratos');
    const rowIndex = rows.findIndex((r) => String(r.Id || r.ID || '') === id);
    if (rowIndex === -1) throw new Error('Contrato não encontrado para atualização.');

    const current = rows[rowIndex];
    const findCurrentKey = (candidates) => Object.keys(current).find((k) => candidates.includes(k.toLowerCase().replace(/[^a-z]/g, '')));
    const keyMap = {
        ativo: findCurrentKey(['ativo']) || 'Ativo',
        vend: findCurrentKey(['vendedor']) || 'Vendedor',
        cli: findCurrentKey(['cliente']) || 'Cliente',
        cid: findCurrentKey(['cidade']) || 'Cidade',
        uni: findCurrentKey(['unidade']) || 'Unidade',
        assin: findCurrentKey(['assinado']) || 'Assinado',
        inicio: findCurrentKey(['inicio']) || 'Inicio',
        fim: findCurrentKey(['fim']) || 'Fim',
        anexo: findCurrentKey(['anexo']) || 'Anexo',
        anexos: findCurrentKey(['anexos']) || 'Anexos',
        renovacoes: findCurrentKey(['renovacoes']) || 'Renovacoes',
        aviso: findCurrentKey(['enviaraviso']) || 'EnviarAviso',
        obs: findCurrentKey(['obs']) || 'Obs',
        pausado: findCurrentKey(['pausado']) || 'Pausado'
    };

    if (!userOwnsRow({ Vendedor: current[keyMap.vend] }, user, 'contratos')) {
        throw new Error('Você não tem permissão para editar este contrato.');
    }
    ensureTextLength(payload.obs, 'Observações');

    const isAdmin = String(user.profile || '').trim().toLowerCase() === 'admin';
    // Só Admin pode reatribuir o dono do contrato — mesmo padrão já usado em
    // Visitas/Propostas/Funil pra impedir manipulação de payload.
    if (payload.ativo !== undefined) current[keyMap.ativo] = payload.ativo;
    if (isAdmin && payload.vendedor !== undefined) current[keyMap.vend] = payload.vendedor;
    if (payload.cliente !== undefined) current[keyMap.cli] = payload.cliente;
    if (payload.cidade !== undefined) current[keyMap.cid] = payload.cidade;
    if (payload.unidade !== undefined) current[keyMap.uni] = payload.unidade;
    if (payload.assinado !== undefined) current[keyMap.assin] = payload.assinado;
    if (payload.inicio !== undefined) current[keyMap.inicio] = payload.inicio ? formatDateFromInput(payload.inicio) : '';
    if (payload.fim !== undefined) {
        const fimAnterior = current[keyMap.fim];
        const fimNovo = payload.fim ? formatDateFromInput(payload.fim) : '';
        // Só conta como renovação quando JÁ tinha uma data de Fim e ela
        // mudou pra outra — preencher o Fim por completo na primeira vez
        // não é renovação, é só cadastro.
        if (fimAnterior && fimNovo && fimAnterior !== fimNovo) {
            const historico = sanitizeRenovacoes(current[keyMap.renovacoes]);
            historico.push({ de: fimAnterior, para: fimNovo, data: formatDate(new Date()), usuario: user.name || '' });
            current[keyMap.renovacoes] = JSON.stringify(historico.slice(-20));
        }
        current[keyMap.fim] = fimNovo;
    }
    if (payload.enviarAviso !== undefined) current[keyMap.aviso] = payload.enviarAviso;
    if (payload.obs !== undefined) current[keyMap.obs] = payload.obs;
    if (payload.anexo !== undefined) current[keyMap.anexo] = payload.anexo;
    if (payload.anexos !== undefined) current[keyMap.anexos] = JSON.stringify(sanitizeAnexos(payload.anexos));
    if (payload.pausado !== undefined) current[keyMap.pausado] = payload.pausado;

    await updateRow('Contratos', rowIndex + 2, headers.map((h) => (current[h] !== undefined ? current[h] : '')));
    clearCacheByPrefix(['ct_', 'contratos_sheet_raw']);
    await logAudit(user, 'editou', 'contrato', id, current[keyMap.cli]);
    // Monta a resposta com o que já está em memória (current, já com os
    // campos atualizados aplicados acima) em vez de reler a aba inteira de
    // novo — mesmo formato que readContratoRows produziria.
    const s = (k) => String((current[k] ?? '') || '');
    const dataKey = findCurrentKey(['data']) || 'Data';
    return {
        status: 'success',
        contrato: {
            id, ativo: s(keyMap.ativo) || 'Sim', data: s(dataKey),
            vendedor: s(keyMap.vend), cliente: s(keyMap.cli), cidade: s(keyMap.cid), unidade: s(keyMap.uni),
            assinado: s(keyMap.assin), inicio: s(keyMap.inicio), fim: s(keyMap.fim),
            anexo: s(keyMap.anexo), anexos: sanitizeAnexos(s(keyMap.anexos)), renovacoes: sanitizeRenovacoes(s(keyMap.renovacoes)),
            enviarAviso: s(keyMap.aviso) || 'Sim', obs: s(keyMap.obs),
            pausado: s(keyMap.pausado) || 'Nao'
        }
    };
}

export async function handleDeleteContrato(payload) {
    const user = await ensureCanDelete(payload.user);
    const id = String(payload.id || '').trim();

    const rows = await getSheetObjects('Contratos');
    const rowIndex = rows.findIndex((r) => String(r.Id || r.ID || '') === id);
    if (rowIndex === -1) throw new Error('Contrato não encontrado para exclusão.');
    const toDelete = rows[rowIndex];
    const vendKeyDel = Object.keys(toDelete).find((k) => k.toLowerCase().replace(/[^a-z]/g, '') === 'vendedor') || 'Vendedor';
    if (!userOwnsRow({ Vendedor: toDelete[vendKeyDel] }, user, 'contratos')) {
        throw new Error('Você não tem permissão para apagar este contrato.');
    }
    const cliKeyForDelete = Object.keys(toDelete).find((k) => k.toLowerCase() === 'cliente') || 'Cliente';
    const cliente = toDelete[cliKeyForDelete] || '';

    await deleteRow('Contratos', rowIndex + 2);
    clearCacheByPrefix(['ct_', 'contratos_sheet_raw']);
    await logAudit(user, 'apagou', 'contrato', id, cliente);
    return { status: 'success', message: 'Contrato apagado.' };
}

// Migração pontual: os 102 contratos da base antiga (sistema AppSheet) que
// tinham PDF/Word anexado, exportados numa única vez em 30/10/2026. Serve
// só pra tela Admin > Importar casar com os contratos já cadastrados aqui
// (por Cliente/Cidade/Data) e o admin confirmar o envio do arquivo de cada
// um. Sem uso depois que essa migração for concluída — pode remover esse
// handler e lib/data/contratos-legacy.js se um dia atrapalhar.
export async function handleGetContratosLegacyData(payload) {
    await ensureAdmin(payload.user);
    return { status: 'success', contratos: LEGACY_CONTRATOS };
}


// ── Usado pelo link de comodato (lib/handlers/comodatos.js) ───────────────
// Lê TODOS os contratos (sem o filtro por vendedor) só pra achar o do
// cliente no servidor — nada disso volta pra tela de quem não pode ver.
export async function listarTodosContratos() {
    return readContratoRows({ profile: 'admin' });
}

// Acrescenta um anexo na lista "Outros anexos" do contrato — nunca apaga
// nem troca os que já existem (o histórico do contrato fica igual).
export async function anexarArquivoAoContrato(contratoId, anexo, user) {
    await ensureContratosSheet();
    const headers = await getHeaders('Contratos');
    const rows = await getSheetObjects('Contratos');
    const rowIndex = rows.findIndex((r) => String(r.Id || r.ID || '') === String(contratoId));
    if (rowIndex === -1) throw new Error('Contrato não encontrado.');
    const current = rows[rowIndex];
    const anexosKey = Object.keys(current).find((k) => k.toLowerCase().replace(/[^a-z]/g, '') === 'anexos') || 'Anexos';
    const lista = sanitizeAnexos(current[anexosKey]);
    if (lista.length >= 30) throw new Error('O contrato já tem 30 anexos extras (limite).');
    lista.push(anexo);
    current[anexosKey] = JSON.stringify(sanitizeAnexos(lista));
    await updateRow('Contratos', rowIndex + 2, headers.map((h) => (current[h] !== undefined ? current[h] : '')));
    clearCacheByPrefix(['ct_', 'contratos_sheet_raw']);
    const cliKey = Object.keys(current).find((k) => k.toLowerCase() === 'cliente') || 'Cliente';
    await logAudit(user, 'anexou (comodato)', 'contrato', String(contratoId), `${current[cliKey] || ''}: ${anexo.nome}`);
    return sanitizeAnexos(current[anexosKey]);
}
