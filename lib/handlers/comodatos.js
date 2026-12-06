import {
    getSheetObjects, getHeaders, appendRow, updateRow, deleteRow, sheetExists, createSheet, withCache, clearCacheByPrefix
} from '../sheets.js';
import { verifyUser, ensureAdmin, formatDate, formatTime, resolveCreateId, ensureTextLength } from '../common.js';
import { logAudit } from '../audit.js';
import { handleCreateVisit } from './visits.js';
import { uploadToDrive, CONTRATOS_FOLDER_ID, ocrTextoDrive } from '../drive.js';
import { batchGetSheetObjects } from '../sheets.js';
import { canAccessClient } from '../common.js';
import { lerDocumentoComodato, norm } from '../comodatoLeitura.js';
import { listarTodosContratos, anexarArquivoAoContrato } from './contratos.js';
import { buildComodatoDocx, EMPRESAS_COMODATO } from '../docxComodato.js';
import { sendPushToVendedor } from './push.js';
import { resolveAdminsAtivos } from './lembreteClientes.js';

// Avisa todo admin ativo (push + aparece no sininho de Notificações) assim
// que o Kadu registra/confere o comodato — pedido explícito do Bruno: ele
// quer saber na hora, sem precisar abrir a tela de Comodatos pra conferir.
// Best-effort: nunca derruba o fluxo principal (ver sendPushToVendedor).
async function avisarAdmins({ title, body }) {
    const admins = await resolveAdminsAtivos();
    for (const [i, a] of admins.entries()) {
        await sendPushToVendedor(a.EmailLogin || a.NomeVendedor, {
            title, body, page: 'comodatos', tag: 'comodato-' + Date.now() + '-' + i, tipo: 'comodato'
        });
    }
}

// Comodato de Equipamento: toda semana o Kadu recebe um link (ver
// lembretesAdmin.js, lembrete de Origem 'comodato-semanal') e registra
// quais clientes ficaram com equipamento emprestado essa semana — um ou
// mais equipamentos por cliente, escolhidos de um catálogo já cadastrado
// (reaproveita a lista "Equipamentos" de Admin > Configurações, a mesma
// usada no Funil — ver handleGetFormData). Cada cliente registrado também
// vira uma Visita de verdade (tipo "Comodato de Equipamento"), e o admin
// depois pode gerar o contrato/recibo em PDF/Word a partir daqui.
const SHEET = 'Comodatos';
const HEADERS = [
    'Id', 'LoteId', 'Cliente', 'Cidade', 'AreaAtuacao', 'Equipamento', 'Quantidade',
    'DataInstalacao', 'Observacao', 'Vendedor', 'Status', 'DataRetirada', 'VisitaId',
    'ConferenciaStatus', 'ConferenciaEm',
    'ContratoUrl', 'ContratoEmpresa', 'ContratoModelo', 'ContratoAssinatura', 'ContratoGeradoEm',
    'CriadoEm', 'AtualizadoEm',
    // Link de comodato com leitura do documento: de onde veio o registro,
    // o arquivo anexado (recibo/NF-e/contrato), o contrato onde ele foi
    // parar e, quando precisa, o motivo de estar "aguardando conferência".
    'Origem', 'AnexoUrl', 'AnexoNome', 'AnexoHash', 'ContratoId', 'Pendencia'
];

async function ensureSheet() {
    if (!(await sheetExists(SHEET))) {
        await createSheet(SHEET);
        await appendRow(SHEET, HEADERS);
        return;
    }
    await withCache('comodatos_headers_ensured', 600, async () => {
        const headers = await getHeaders(SHEET);
        const missing = HEADERS.filter((h) => !headers.includes(h));
        if (missing.length) await updateRow(SHEET, 1, [...headers, ...missing]);
        return true;
    });
}

function isAdminOrGerente(user) {
    const p = String(user.profile || '').trim().toLowerCase();
    return p === 'admin' || p === 'gerente';
}

function rowToObject(row) {
    return {
        id: String(row.Id || ''),
        loteId: String(row.LoteId || ''),
        cliente: row.Cliente || '',
        cidade: row.Cidade || '',
        areaAtuacao: row.AreaAtuacao || '',
        equipamento: row.Equipamento || '',
        quantidade: Number(row.Quantidade) || 1,
        dataInstalacao: row.DataInstalacao || '',
        observacao: row.Observacao || '',
        vendedor: row.Vendedor || '',
        status: row.Status || 'Ativo',
        dataRetirada: row.DataRetirada || '',
        visitaId: row.VisitaId || '',
        conferenciaStatus: row.ConferenciaStatus || '',
        conferenciaEm: row.ConferenciaEm || '',
        contratoUrl: row.ContratoUrl || '',
        contratoEmpresa: row.ContratoEmpresa || '',
        contratoModelo: row.ContratoModelo || '',
        contratoAssinatura: row.ContratoAssinatura || '',
        contratoGeradoEm: row.ContratoGeradoEm || '',
        criadoEm: row.CriadoEm || '',
        atualizadoEm: row.AtualizadoEm || '',
        origem: row.Origem || '',
        anexoUrl: row.AnexoUrl || '',
        anexoNome: row.AnexoNome || '',
        anexoHash: row.AnexoHash || '',
        contratoId: row.ContratoId || '',
        pendencia: row.Pendencia || ''
    };
}

async function readComodatoRows() {
    await ensureSheet();
    const rows = await withCache('comodatos_all', 60, () => getSheetObjects(SHEET));
    return rows.map(rowToObject);
}

// ── Listar (painel admin) ───────────────────────────────────────────────
export async function handleGetComodatos(payload) {
    const user = await verifyUser(payload.user);
    if (!isAdminOrGerente(user)) throw new Error('Acesso restrito.');
    const comodatos = await readComodatoRows();
    return { status: 'success', comodatos };
}

function validarEquipamentos(equipamentos) {
    const list = Array.isArray(equipamentos) ? equipamentos : [];
    const limpos = list
        .map((e) => ({ nome: String((e && e.nome) || '').trim(), quantidade: Math.max(1, Number(e && e.quantidade) || 1) }))
        .filter((e) => e.nome);
    return limpos;
}

// ── Kadu registra o comodato da semana (um ou mais clientes, um ou mais
// equipamentos por cliente) ─────────────────────────────────────────────
export async function handleCreateComodatoLote(payload) {
    const user = await verifyUser(payload.user);
    const blocos = Array.isArray(payload.clientes) ? payload.clientes : [];
    if (!blocos.length) throw new Error('Informe pelo menos um cliente.');

    const normalizados = blocos.map((b) => ({
        cliente: String((b && b.cliente) || '').trim(),
        cidade: String((b && b.cidade) || '').trim(),
        areaAtuacao: String((b && b.areaAtuacao) || '').trim(),
        dataInstalacao: (b && b.dataInstalacao) || '',
        observacao: String((b && b.observacao) || '').trim(),
        equipamentos: validarEquipamentos(b && b.equipamentos),
        pendencia: String((b && b.pendencia) || '').trim().slice(0, 200)
    }));
    for (const b of normalizados) {
        if (!b.cliente) throw new Error('Informe o cliente em cada bloco.');
        if (!b.dataInstalacao) throw new Error(`Informe a data da instalação para ${b.cliente}.`);
        if (!b.equipamentos.length) throw new Error(`Informe ao menos um equipamento para ${b.cliente}.`);
        ensureTextLength(b.observacao, 'Observação');
    }

    await ensureSheet();
    const headers = await getHeaders(SHEET);
    const baseId = resolveCreateId(payload);
    const loteId = String(baseId);
    if (payload._queueRetry) {
        const existing = await getSheetObjects(SHEET);
        if (existing.some((r) => String(r.LoteId || '') === loteId)) {
            return { status: 'success', loteId };
        }
    }

    const now = formatDate(new Date());
    const visitas = [];
    let seq = 0;
    for (const bloco of normalizados) {
        const resumoItens = bloco.equipamentos.map((e) => `${e.quantidade}x ${e.nome}`).join(', ');
        const observacaoVisita = `Comodato de equipamento registrado: ${resumoItens}.${bloco.observacao ? ' ' + bloco.observacao : ''}`;
        let visitaId = '';
        try {
            const createRes = await handleCreateVisit({
                user: payload.user,
                dataVisita: bloco.dataInstalacao,
                horario: formatTime(new Date()),
                cliente: bloco.cliente,
                cidade: bloco.cidade,
                areaAtuacao: bloco.areaAtuacao,
                tipoVisita: 'Comodato de Equipamento',
                observacao: observacaoVisita
            });
            const createdVisit = createRes && (createRes.visit || (createRes.visits && createRes.visits[0]));
            visitaId = createdVisit ? String(createdVisit.ID || createdVisit.id || '') : '';
        } catch (e) {
            // Não bloqueia o registro do comodato por causa da visita (ex.:
            // cidade/área de atuação vieram vazias porque o cliente não está
            // no cadastro) — o comodato em si é o que importa salvar.
        }
        if (visitaId) visitas.push({ cliente: bloco.cliente, visitaId });

        for (const equip of bloco.equipamentos) {
            const fields = {
                Id: `${baseId}_${seq}`, LoteId: loteId, Cliente: bloco.cliente, Cidade: bloco.cidade, AreaAtuacao: bloco.areaAtuacao,
                Equipamento: equip.nome, Quantidade: equip.quantidade, DataInstalacao: bloco.dataInstalacao,
                Observacao: bloco.observacao, Vendedor: user.name, Status: 'Ativo', DataRetirada: '', VisitaId: visitaId,
                ConferenciaStatus: '', ConferenciaEm: '',
                ContratoUrl: '', ContratoEmpresa: '', ContratoModelo: '', ContratoAssinatura: '', ContratoGeradoEm: '',
                CriadoEm: now, AtualizadoEm: now,
                Origem: isAdminOrGerente(user) ? 'app' : 'link',
                AnexoUrl: '', AnexoNome: '', AnexoHash: '', ContratoId: '', Pendencia: bloco.pendencia
            };
            await appendRow(SHEET, headers.map((h) => (fields[h] !== undefined ? fields[h] : '')));
            seq++;
        }
    }

    clearCacheByPrefix(['comodatos_']);
    await logAudit(user, 'registrou', 'comodato', loteId, normalizados.map((b) => b.cliente).join(', '));

    const nomesClientes = normalizados.map((b) => b.cliente).join(', ');
    const totalItens = normalizados.reduce((sum, b) => sum + b.equipamentos.length, 0);
    await avisarAdmins({
        title: `🔧 ${user.name.split(' ')[0]} registrou comodato`,
        body: `${normalizados.length} cliente${normalizados.length > 1 ? 's' : ''} (${totalItens} ite${totalItens > 1 ? 'ns' : 'm'}): ${nomesClientes}`
    });

    return { status: 'success', loteId, clientes: normalizados.length, visitas };
}

// ── Admin marca um grupo (cliente + equipamentos de um lote) como retirado
export async function handleMarcarComodatoRetirado(payload) {
    const user = await ensureAdmin(payload.user);
    const ids = Array.from(new Set((payload.ids || []).map((x) => String(x || '').trim()).filter(Boolean)));
    if (!ids.length) throw new Error('Nenhum item selecionado.');

    await ensureSheet();
    const headers = await getHeaders(SHEET);
    const rows = await getSheetObjects(SHEET);
    const hoje = formatDate(new Date());
    let marcados = 0;
    for (let i = 0; i < rows.length; i++) {
        if (!ids.includes(String(rows[i].Id || ''))) continue;
        const r = rows[i];
        r.Status = 'Retirado';
        r.DataRetirada = hoje;
        r.AtualizadoEm = hoje;
        await updateRow(SHEET, i + 2, headers.map((h) => (r[h] !== undefined ? r[h] : '')));
        marcados++;
    }
    if (!marcados) throw new Error('Nenhum dos itens foi encontrado.');
    clearCacheByPrefix(['comodatos_']);
    await logAudit(user, 'marcou retirado', 'comodato', ids.join(','), `${marcados} item(ns)`);
    return { status: 'success', marcados };
}

// ── Kadu confirma, na conferência periódica, quais itens ainda estão com
// o cliente — só sinaliza (ConferenciaStatus), quem efetiva a retirada no
// painel continua sendo o admin (handleMarcarComodatoRetirado acima).
export async function handleRegistrarConferenciaComodato(payload) {
    const user = await verifyUser(payload.user);
    const respostas = Array.isArray(payload.respostas) ? payload.respostas : [];
    if (!respostas.length) throw new Error('Nenhuma resposta enviada.');
    const porId = new Map(respostas.map((r) => [String(r.id || ''), String(r.status || '').trim()]));

    await ensureSheet();
    const headers = await getHeaders(SHEET);
    const rows = await getSheetObjects(SHEET);
    const now = formatDate(new Date());
    let atualizados = 0;
    for (let i = 0; i < rows.length; i++) {
        const id = String(rows[i].Id || '');
        if (!porId.has(id)) continue;
        const status = porId.get(id);
        if (!['confirmado', 'nao_encontrado'].includes(status)) continue;
        const r = rows[i];
        r.ConferenciaStatus = status;
        r.ConferenciaEm = now;
        await updateRow(SHEET, i + 2, headers.map((h) => (r[h] !== undefined ? r[h] : '')));
        atualizados++;
    }
    clearCacheByPrefix(['comodatos_']);
    await logAudit(user, 'respondeu conferência', 'comodato', '', `${atualizados} item(ns)`);

    const confirmados = respostas.filter((r) => r.status === 'confirmado').length;
    const naoEncontrados = respostas.filter((r) => r.status === 'nao_encontrado').length;
    await avisarAdmins({
        title: `🔍 ${user.name.split(' ')[0]} respondeu a conferência de comodato`,
        body: `${confirmados} confirmado${confirmados === 1 ? '' : 's'}${naoEncontrados ? `, ${naoEncontrados} não encontrado${naoEncontrados === 1 ? '' : 's'}` : ''}`
    });

    return { status: 'success', atualizados };
}

// ── Gera o contrato/recibo (Word) e sobe pro Drive, na pasta já usada por
// Contratos (CONTRATOS_FOLDER_ID) — sem pasta nova pra configurar.
export async function handleGerarContratoComodato(payload) {
    const user = await ensureAdmin(payload.user);
    const loteId = String(payload.loteId || '').trim();
    const cliente = String(payload.cliente || '').trim();
    if (!loteId || !cliente) throw new Error('Informe o lote e o cliente.');
    const empresaKey = EMPRESAS_COMODATO[payload.empresa] ? payload.empresa : 'hygicare';
    const modelo = payload.modelo === 'simples' ? 'simples' : 'elaborado';
    const assinatura = payload.assinatura === 'app' ? 'app' : 'externa';

    await ensureSheet();
    const headers = await getHeaders(SHEET);
    const rows = await getSheetObjects(SHEET);
    const indices = [];
    rows.forEach((r, i) => { if (String(r.LoteId || '') === loteId && String(r.Cliente || '') === cliente) indices.push(i); });
    if (!indices.length) throw new Error('Comodato não encontrado.');

    const itens = indices.map((i) => ({ equipamento: rows[i].Equipamento || '', quantidade: Number(rows[i].Quantidade) || 1, observacao: '' }));
    const observacao = rows[indices[0]].Observacao || '';
    const overrides = (payload.clienteOverrides && typeof payload.clienteOverrides === 'object') ? payload.clienteOverrides : {};
    const clienteInfo = {
        nome: cliente,
        cnpj: String(overrides.cnpj || '').trim(),
        endereco: String(overrides.endereco || '').trim(),
        bairro: String(overrides.bairro || '').trim(),
        cidade: String(overrides.cidade || rows[indices[0]].Cidade || '').trim(),
        estado: String(overrides.estado || '').trim(),
        cep: String(overrides.cep || '').trim()
    };

    const buffer = await buildComodatoDocx({ empresaKey, modelo, cliente: clienteInfo, itens, dataContrato: new Date(), observacao });
    const nomeArquivo = `Comodato - ${cliente} - ${formatDate(new Date()).replace(/\//g, '-')}.docx`;
    const upload = await uploadToDrive({
        folderId: CONTRATOS_FOLDER_ID,
        name: nomeArquivo,
        base64: buffer.toString('base64'),
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        kind: 'documento'
    });

    const now = formatDate(new Date());
    for (const i of indices) {
        const r = rows[i];
        r.ContratoUrl = upload.viewUrl;
        r.ContratoEmpresa = empresaKey;
        r.ContratoModelo = modelo;
        r.ContratoAssinatura = assinatura;
        r.ContratoGeradoEm = now;
        r.AtualizadoEm = now;
        await updateRow(SHEET, i + 2, headers.map((h) => (r[h] !== undefined ? r[h] : '')));
    }
    clearCacheByPrefix(['comodatos_']);
    await logAudit(user, 'gerou contrato', 'comodato', loteId, cliente);

    return { status: 'success', url: upload.viewUrl };
}


// ── Link do Kadu: leitura automática do documento ──────────────────────
// Recebe o arquivo (PDF/foto), extrai o texto pelo OCR do Drive e tenta
// achar cliente (CNPJ ou nome, só entre os clientes que a pessoa já pode
// ver no formulário), equipamentos da lista atual, quantidades e data.
// NÃO grava nada — só devolve sugestões pra conferência na tela.
export async function handleLerDocumentoComodato(payload) {
    const user = await verifyUser(payload.user);
    const dataUrl = String(payload.arquivo || '');
    if (!dataUrl) throw new Error('Nenhum arquivo recebido.');
    const texto = await ocrTextoDrive({ dataUrl });
    const sheets = await withCache('formdata_all', 300, () => batchGetSheetObjects(['Cidades', 'AreasAtuacao', 'PotenciaisCliente', 'Aplicacoes', 'Equipamentos', 'TiposVisita', 'Clientes', 'Vendedores']));
    const clientes = (sheets.Clientes || [])
        .filter((row) => canAccessClient(row, user))
        .map((row) => ({
            nome: row['Nome do Cliente'] || '',
            nomeFantasia: row['Nome Fantasia'] || '',
            cnpj: row.CNPJ || row.Cnpj || row['CNPJ/CPF'] || '',
            cidade: row.Cidade || ''
        }))
        .filter((c) => c.nome);
    const equipamentos = Array.isArray(payload.equipamentos) ? payload.equipamentos.map(String).filter(Boolean).slice(0, 300) : [];
    const r = lerDocumentoComodato(texto, { clientes, equipamentos });
    // CNPJ nunca volta pra tela (a coluna é escondida de propósito).
    const limpa = (c) => (c ? { nome: c.nome, nomeFantasia: c.nomeFantasia, cidade: c.cidade } : null);
    return {
        status: 'success',
        leitura: {
            tipo: r.tipo,
            cliente: { status: r.cliente.status, por: r.cliente.por, cliente: limpa(r.cliente.cliente), candidatos: r.cliente.candidatos.map(limpa), nomeLido: r.cliente.nomeLido || '' },
            equipamentos: r.equipamentos,
            naoCasadas: r.naoCasadas,
            data: r.data,
            texto: texto.replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000)
        }
    };
}

function contratosDoCliente(todos, cliente) {
    const alvo = norm(cliente);
    return todos.filter((c) => norm(c.cliente) === alvo);
}

function anexoDuplicado(contrato, hash, nome) {
    const lista = contrato.anexos || [];
    return lista.find((a) => (hash && a.hash && a.hash === hash) || (nome && norm(a.nome) === norm(nome))) || null;
}

// Antes de enviar: pra onde vai cada anexo e se o arquivo já está lá.
export async function handleVerificarAnexoComodato(payload) {
    await verifyUser(payload.user);
    const itens = Array.isArray(payload.itens) ? payload.itens.slice(0, 20) : [];
    const todos = await listarTodosContratos();
    return {
        status: 'success',
        itens: itens.map((it) => {
            const cts = contratosDoCliente(todos, it.cliente);
            const unico = cts.length === 1 ? cts[0] : null;
            const dup = unico ? anexoDuplicado(unico, String(it.hash || ''), String(it.nome || '')) : null;
            return {
                cliente: it.cliente,
                contratos: cts.map((c) => ({ id: c.id, cliente: c.cliente, unidade: c.unidade, fim: c.fim })),
                duplicado: dup ? { nome: dup.nome, data: dup.data || '', origem: dup.origem || '' } : null
            };
        })
    };
}

async function atualizarLinhasDoGrupo(loteId, cliente, patch) {
    await ensureSheet();
    const headers = await getHeaders(SHEET);
    const rows = await getSheetObjects(SHEET);
    let n = 0;
    for (let i = 0; i < rows.length; i++) {
        if (String(rows[i].LoteId || '') !== String(loteId) || String(rows[i].Cliente || '') !== String(cliente)) continue;
        Object.assign(rows[i], patch, { AtualizadoEm: formatDate(new Date()) });
        await updateRow(SHEET, i + 2, headers.map((h) => (rows[i][h] !== undefined ? rows[i][h] : '')));
        n++;
    }
    clearCacheByPrefix(['comodatos_']);
    return n;
}

function primeiroNome(nome) {
    const p = String(nome || '').trim().split(/\s+/)[0] || '';
    return p ? p[0].toUpperCase() + p.slice(1).toLowerCase() : '';
}

// Depois do lote criado: sobe o arquivo e põe no contrato do cliente.
// - 1 contrato: anexa (se o mesmo arquivo já estiver lá, só anexa de novo
//   com forcar=true; sem forcar, reaproveita o anexo que já existe).
// - nenhum ou mais de um: guarda o arquivo no registro e deixa
//   "aguardando conferência" — nunca cria contrato.
export async function handleAnexarArquivoComodato(payload) {
    const user = await verifyUser(payload.user);
    const loteId = String(payload.loteId || '').trim();
    const cliente = String(payload.cliente || '').trim();
    const nome = String(payload.nome || 'documento').trim().slice(0, 150);
    const hash = String(payload.hash || '').slice(0, 80);
    if (!loteId || !cliente) throw new Error('Informe o lote e o cliente.');

    const todos = await listarTodosContratos();
    const cts = payload.contratoId ? todos.filter((c) => String(c.id) === String(payload.contratoId)) : contratosDoCliente(todos, cliente);
    const unico = cts.length === 1 ? cts[0] : null;
    const dup = unico ? anexoDuplicado(unico, hash, nome) : null;

    if (dup && !payload.forcar) {
        await atualizarLinhasDoGrupo(loteId, cliente, { AnexoUrl: dup.url, AnexoNome: dup.nome, AnexoHash: hash, ContratoId: unico.id });
        return { status: 'success', resultado: 'ja_existia', contratoId: unico.id };
    }

    const dataUrl = String(payload.arquivo || '');
    if (!dataUrl) throw new Error('Arquivo não recebido.');
    const mime = (dataUrl.match(/^data:([^;,]+);base64,/) || [])[1] || '';
    const kind = /^image\//i.test(mime) ? 'image' : 'documento';
    const up = await uploadToDrive({ folderId: CONTRATOS_FOLDER_ID, name: `Comodato - ${cliente} - ${nome}`, dataUrl, kind });

    const hoje = formatDate(new Date());
    const origem = `via ${primeiroNome(user.name) || 'link de comodato'}`;
    if (unico) {
        await anexarArquivoAoContrato(unico.id, { nome, url: up.viewUrl, origem, data: hoje, hash }, user);
        await atualizarLinhasDoGrupo(loteId, cliente, { AnexoUrl: up.viewUrl, AnexoNome: nome, AnexoHash: hash, ContratoId: unico.id });
        return { status: 'success', resultado: 'anexado', contratoId: unico.id };
    }
    const motivo = cts.length ? 'Cliente com mais de um contrato — escolher em qual anexar' : 'Cliente sem contrato — anexo guardado, aguardando conferência';
    const rows = await readComodatoRows();
    const pendAtual = (rows.find((r) => r.loteId === loteId && r.cliente === cliente) || {}).pendencia || '';
    await atualizarLinhasDoGrupo(loteId, cliente, { AnexoUrl: up.viewUrl, AnexoNome: nome, AnexoHash: hash, Pendencia: pendAtual ? `${pendAtual} · ${motivo}` : motivo });
    return { status: 'success', resultado: cts.length ? 'varios_contratos' : 'sem_contrato' };
}

// Admin confere um registro "aguardando conferência": corrige o cliente
// (opcional) e/ou escolhe o contrato — se tiver anexo, ele vai pro
// contrato escolhido (sem duplicar). Nunca cria contrato.
export async function handleResolverComodatoPendente(payload) {
    const user = await ensureAdmin(payload.user);
    const loteId = String(payload.loteId || '').trim();
    const cliente = String(payload.cliente || '').trim();
    const novoCliente = String(payload.novoCliente || '').trim() || cliente;
    const contratoId = String(payload.contratoId || '').trim();
    const rows = (await readComodatoRows()).filter((r) => r.loteId === loteId && r.cliente === cliente);
    if (!rows.length) throw new Error('Comodato não encontrado.');
    const g = rows[0];
    const patch = { Cliente: novoCliente, Pendencia: '' };
    let anexou = false;
    if (contratoId) {
        const todos = await listarTodosContratos();
        const ct = todos.find((c) => String(c.id) === contratoId);
        if (!ct) throw new Error('Contrato não encontrado.');
        patch.ContratoId = contratoId;
        if (g.anexoUrl && !anexoDuplicado(ct, g.anexoHash, g.anexoNome) && !(ct.anexos || []).some((a) => a.url === g.anexoUrl)) {
            await anexarArquivoAoContrato(contratoId, { nome: g.anexoNome || 'Documento do comodato', url: g.anexoUrl, origem: `via ${primeiroNome(g.vendedor) || 'link de comodato'}`, data: formatDate(new Date()), hash: g.anexoHash }, user);
            anexou = true;
        }
    }
    await atualizarLinhasDoGrupo(loteId, cliente, patch);
    await logAudit(user, 'conferiu', 'comodato', loteId, `${cliente}${novoCliente !== cliente ? ' → ' + novoCliente : ''}`);
    return { status: 'success', anexou };
}

// ── Admin edita um registro (cliente + equipamentos de um lote) ─────────
// Ajusta cliente, data, observação e equipamentos. Quantidade 0 tira o
// item; equipamento novo vira linha nova do MESMO lote. Visita, anexo e
// contrato vinculados continuam como estavam.
export async function handleEditarComodato(payload) {
    const user = await ensureAdmin(payload.user);
    const loteId = String(payload.loteId || '').trim();
    const cliente = String(payload.cliente || '').trim();
    const novoCliente = String(payload.novoCliente || '').trim() || cliente;
    const dataInstalacao = String(payload.dataInstalacao || '').trim();
    const observacao = String(payload.observacao ?? '').trim();
    ensureTextLength(observacao, 'Observação');
    const itens = Array.isArray(payload.itens) ? payload.itens : [];
    const limpos = itens.map((it) => ({ id: String(it.id || ''), nome: String(it.nome || '').trim(), quantidade: Math.max(0, Math.floor(Number(it.quantidade) || 0)) })).filter((it) => it.nome);
    if (!limpos.some((it) => it.quantidade > 0)) throw new Error('Deixe pelo menos um equipamento (ou use Excluir).');
    if (!dataInstalacao) throw new Error('Informe a data da instalação.');

    await ensureSheet();
    const headers = await getHeaders(SHEET);
    const rows = await getSheetObjects(SHEET);
    const doGrupo = [];
    rows.forEach((r, i) => { if (String(r.LoteId || '') === loteId && String(r.Cliente || '') === cliente) doGrupo.push(i); });
    if (!doGrupo.length) throw new Error('Comodato não encontrado.');
    const modelo = { ...rows[doGrupo[0]] };
    const now = formatDate(new Date());

    const apagar = [];
    for (const i of doGrupo) {
        const r = rows[i];
        const it = limpos.find((x) => x.id && x.id === String(r.Id || ''));
        if (!it || it.quantidade === 0) { apagar.push(i); continue; }
        Object.assign(r, { Cliente: novoCliente, DataInstalacao: dataInstalacao, Observacao: observacao, Equipamento: it.nome, Quantidade: it.quantidade, AtualizadoEm: now });
        await updateRow(SHEET, i + 2, headers.map((h) => (r[h] !== undefined ? r[h] : '')));
    }
    let seq = 0;
    for (const it of limpos.filter((x) => !x.id && x.quantidade > 0)) {
        const fields = { ...modelo, Id: `${loteId}_e${Date.now()}${seq++}`, Cliente: novoCliente, DataInstalacao: dataInstalacao, Observacao: observacao, Equipamento: it.nome, Quantidade: it.quantidade, Status: 'Ativo', DataRetirada: '', CriadoEm: now, AtualizadoEm: now };
        await appendRow(SHEET, headers.map((h) => (fields[h] !== undefined ? fields[h] : '')));
    }
    // Apaga de baixo pra cima pra não deslocar as linhas que faltam.
    for (const i of apagar.sort((a, b) => b - a)) await deleteRow(SHEET, i + 2);
    clearCacheByPrefix(['comodatos_']);
    await logAudit(user, 'editou', 'comodato', loteId, `${cliente}${novoCliente !== cliente ? ' → ' + novoCliente : ''}`);
    return { status: 'success' };
}

// ── Admin exclui um registro (todas as linhas do cliente nesse lote) ────
// Só a linha do comodato sai: a visita gerada, o anexo no Drive e o anexo
// no contrato do cliente continuam onde estão.
export async function handleExcluirComodato(payload) {
    const user = await ensureAdmin(payload.user);
    const loteId = String(payload.loteId || '').trim();
    const cliente = String(payload.cliente || '').trim();
    await ensureSheet();
    const rows = await getSheetObjects(SHEET);
    const idx = [];
    rows.forEach((r, i) => { if (String(r.LoteId || '') === loteId && String(r.Cliente || '') === cliente) idx.push(i); });
    if (!idx.length) throw new Error('Comodato não encontrado.');
    const resumo = idx.map((i) => `${rows[i].Quantidade || 1}x ${rows[i].Equipamento || ''}`).join(', ');
    for (const i of idx.sort((a, b) => b - a)) await deleteRow(SHEET, i + 2);
    clearCacheByPrefix(['comodatos_']);
    await logAudit(user, 'excluiu', 'comodato', loteId, `${cliente}: ${resumo}`);
    return { status: 'success', excluidos: idx.length };
}
