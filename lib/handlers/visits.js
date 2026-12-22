import { getSheetObjects, getHeaders, appendRow, updateRow, deleteRow, withCache, clearCacheByPrefix } from '../sheets.js';
import { verifyUser, filterByUser, hasSyncColumn, parseDate, formatDate, formatTime, formatDateFromInput, userOwnsRow, resolveCreateId, ensureTextLength, canFotosVisita, canVariasVisitas, readTecnicos } from '../common.js';
import { ensureCanDelete } from './config.js';
import { logAudit } from '../audit.js';
import { sendPushToVendedor } from './push.js';
import { uploadToDrive, deleteDriveFile, fotosVisitasFolderId } from '../drive.js';

// ── Fotos da visita (até 2, no Google Drive) ────────────────────────────
// A planilha guarda só os ids do Drive ("id1,id2") na coluna Fotos. As
// fotos chegam já comprimidas pelo celular (~200 KB) como data URL DENTRO
// do próprio createVisit/updateVisit — assim, sem sinal, elas esperam na
// mesma fila offline da visita e sobem junto quando a conexão volta.
const MAX_FOTOS_VISITA = 2;
const ehDataUrl = (x) => typeof x === 'string' && x.startsWith('data:');
function parseFotoIds(value) {
    return String(value || '').split(',').map((s) => s.trim()).filter((s) => /^[a-zA-Z0-9_-]{10,}$/.test(s));
}

// Sobe as fotos novas e devolve { ids, aviso }. Falha no Drive NÃO derruba a
// visita: ela é gravada sem as fotos e o aviso volta pra tela — perder o
// registro inteiro (principalmente um que estava na fila offline) por causa
// de foto seria pior.
async function subirFotosVisita(dataUrls, cliente) {
    const ids = [];
    if (!dataUrls.length) return { ids, aviso: '' };
    try {
        const folderId = await fotosVisitasFolderId();
        const base = `visita-${String(cliente || 'cliente').slice(0, 60)}-${new Date().toISOString().slice(0, 10)}`;
        for (const [i, dataUrl] of dataUrls.entries()) {
            const up = await uploadToDrive({ folderId, name: `${base}-${Date.now()}-${i + 1}.jpg`, dataUrl, kind: 'image' });
            ids.push(up.id);
        }
        return { ids, aviso: '' };
    } catch (e) {
        console.error('Fotos da visita', e && e.message);
        return { ids, aviso: `A visita foi salva, mas ${ids.length ? 'nem todas as fotos subiram' : 'as fotos não subiram'} (${(e && e.message) || 'erro no Drive'}). Anexe de novo pelo Editar.` };
    }
}

// Apaga do Drive as fotos que nenhuma OUTRA linha usa mais — uma visita com
// vários tipos vira várias linhas com as mesmas fotos.
async function apagarFotosOrfas(ids, rows, ignorarIndex) {
    const emUso = new Set();
    rows.forEach((r, i) => { if (i !== ignorarIndex) parseFotoIds(r.Fotos).forEach((id) => emUso.add(id)); });
    for (const id of ids) { if (!emUso.has(id)) await deleteDriveFile(id); }
}

// "Detalhes" do log de auditoria pra visita leva a data junto do cliente —
// aparece tanto na aba Auditoria quanto no aviso push pros admins/gerentes
// (ver notificarMovimentacao em lib/audit.js), que senão só mostrava o
// nome do cliente sem dizer de qual dia é a visita.
const auditDetalhesVisita = (cliente, dataVisita) => (dataVisita ? `${cliente || 'Cliente'} — ${dataVisita}` : (cliente || ''));

export function normalizeVisitRow(row) {
    return {
        ID: String(row.ID || ''),
        'Prospecção': row['Prospecção'] || row['Prospeccao'] || '',
        'Vendedor/Gerente': row['Vendedor/Gerente'] || '',
        'Data da Visita': row['Data da Visita'] || '',
        'Horário': row['Horário'] || row['Horario'] || '',
        'Cliente': row['Cliente'] || '',
        'Contato': row['Contato'] || '',
        'Cidade': row['Cidade'] || '',
        'Área de Atuação': row['Área de Atuação'] || row['Area de Atuacao'] || '',
        'Potencial do Cliente': row['Potencial do Cliente'] || '',
        'Tipo da Visita': row['Tipo da Visita'] || '',
        'Gerência': row['Gerência'] || row['Gerencia'] || '',
        'Qual o Veículo?': row['Qual o Veículo?'] || row['Qual o Veiculo?'] || '',
        'Observação': row['Observação'] || row['Observacao'] || '',
        'Latitude': row['Latitude'] || '',
        'Longitude': row['Longitude'] || '',
        'TeveDespesas': row['TeveDespesas'] || '',
        'ValorDespesas': row['ValorDespesas'] || '',
        'FunilVinculado': row['FunilVinculado'] || '',
        'PropostaVinculada': row['PropostaVinculada'] || '',
        'SinalizadaVinculo': row['SinalizadaVinculo'] || '',
        'Fotos': row['Fotos'] || '',
        'SyncTimestamp': Number(row.SyncTimestamp) || 0
    };
}

// Check-in por geolocalização foi adicionado depois que a aba Visitas já
// existia — mesmo padrão de ensureFunilAtualizacaoColumn (funil.js): garante
// as colunas uma vez (cache 600s) em vez de checar em toda escrita.
async function ensureVisitasGeoColumns() {
    await withCache('visitas_geo_ensured', 600, async () => {
        const headers = await getHeaders('Visitas');
        const missing = ['Latitude', 'Longitude'].filter((h) => !headers.includes(h));
        if (missing.length) {
            await updateRow('Visitas', 1, [...headers, ...missing]);
        }
        return true;
    });
}

// "Teve Despesas?"/"Valor R$" — liberado só pra quem tem PermDespesas
// (Admin > Usuários), mesmo padrão de coluna adicionada depois da aba já
// existir (ver ensureVisitasGeoColumns acima).
async function ensureVisitasDespesasColumns() {
    await withCache('visitas_despesas_ensured', 600, async () => {
        const headers = await getHeaders('Visitas');
        const missing = ['TeveDespesas', 'ValorDespesas'].filter((h) => !headers.includes(h));
        if (missing.length) {
            await updateRow('Visitas', 1, [...headers, ...missing]);
        }
        return true;
    });
}

// Vínculo manual com uma oportunidade do Funil ou uma Proposta (ver
// handleLinkVisitaFunil/handleLinkVisitaProposta), e o sinalizador manual
// "preciso incluir isso em Proposta/Funil depois" (ver
// handleToggleSinalizarVisita) — pedido pra quando o vendedor está no
// celular (onde a busca de Vincular fica apertada, ver components.css) e só
// quer marcar a visita pra tratar depois no computador. Mesmo padrão de
// coluna adicionada depois da aba já existir.
async function ensureVisitasFunilColumn() {
    await withCache('visitas_funil_ensured', 600, async () => {
        const headers = await getHeaders('Visitas');
        const missing = ['FunilVinculado', 'PropostaVinculada', 'SinalizadaVinculo'].filter((h) => !headers.includes(h));
        if (missing.length) {
            await updateRow('Visitas', 1, [...headers, ...missing]);
        }
        return true;
    });
}

async function ensureVisitasFotosColumn() {
    await withCache('visitas_fotos_ensured', 600, async () => {
        const headers = await getHeaders('Visitas');
        if (!headers.includes('Fotos')) {
            await updateRow('Visitas', 1, [...headers, 'Fotos']);
        }
        return true;
    });
}

function buildVisitRow(headers, payload, id) {
    const map = {
        'ID': id,
        'Prospecção': payload.prospeccao,
        'Prospeccao': payload.prospeccao,
        'Vendedor/Gerente': payload.vendedorGerente,
        'Data da Visita': formatDateFromInput(payload.dataVisita),
        'Horário': payload.horario,
        'Horario': payload.horario,
        'Cliente': payload.cliente,
        'Contato': payload.contato,
        'Cidade': payload.cidade,
        'Área de Atuação': payload.areaAtuacao,
        'Area de Atuacao': payload.areaAtuacao,
        'Potencial do Cliente': payload.potencialCliente,
        'Tipo da Visita': payload.tipoVisita,
        'Gerência': payload.gerencia,
        'Gerencia': payload.gerencia,
        'Qual o Veículo?': payload.veiculo,
        'Qual o Veiculo?': payload.veiculo,
        'Observação': payload.observacao,
        'Observacao': payload.observacao,
        'Latitude': payload.latitude ?? '',
        'Longitude': payload.longitude ?? '',
        'TeveDespesas': payload.teveDespesas || '',
        'ValorDespesas': payload.teveDespesas === 'Sim' ? (payload.valorDespesas || '') : '',
        'FunilVinculado': payload.funilVinculado || '',
        'PropostaVinculada': payload.propostaVinculada || '',
        'SinalizadaVinculo': payload.sinalizadaVinculo || '',
        'Fotos': (payload.fotosIds || []).join(','),
        'SyncTimestamp': Date.now()
    };
    return headers.map((header) => (map[header] !== undefined && map[header] !== null) ? map[header] : '');
}

function validateRequiredVisitFields(payload) {
    if (!payload.dataVisita) throw new Error('Data da visita é obrigatória.');
    if (!payload.horario) throw new Error('Horário é obrigatório.');
    if (!payload.cliente) throw new Error('Cliente é obrigatório.');
    if (!payload.cidade) throw new Error('Cidade é obrigatória.');
    if (!payload.areaAtuacao) throw new Error('Área de atuação é obrigatória.');
    ensureTextLength(payload.observacao, 'Observação');
    if (payload.teveDespesas === 'Sim' && !String(payload.valorDespesas || '').trim()) {
        throw new Error('Informe o valor das despesas.');
    }
}

function buildVisitResponse(payload, id) {
    return {
        ID: id,
        'Prospecção': payload.prospeccao,
        'Vendedor/Gerente': payload.vendedorGerente,
        'Data da Visita': formatDateFromInput(payload.dataVisita),
        'Horário': payload.horario,
        'Cliente': payload.cliente,
        'Contato': payload.contato,
        'Cidade': payload.cidade,
        'Área de Atuação': payload.areaAtuacao,
        'Potencial do Cliente': payload.potencialCliente,
        'Tipo da Visita': payload.tipoVisita,
        'Gerência': payload.gerencia,
        'Qual o Veículo?': payload.veiculo,
        'Observação': payload.observacao,
        'Latitude': payload.latitude || '',
        'Longitude': payload.longitude || '',
        'TeveDespesas': payload.teveDespesas || '',
        'ValorDespesas': payload.teveDespesas === 'Sim' ? (payload.valorDespesas || '') : '',
        'Fotos': (payload.fotosIds || []).join(',')
    };
}

export async function handleGetVisits(payload) {
    const requestStartedAt = Date.now();
    const user = await verifyUser(payload.user);
    const dias = typeof payload.dias === 'number' ? payload.dias : (typeof payload.meses === 'number' ? payload.meses * 30 : 30);
    const scope = dias === 0 ? 'all' : dias + 'd';
    const cacheKey = dias === 0 ? 'v_' + user.email + '_all' : 'v_' + user.email + '_' + dias + 'd';

    let visits = await withCache(cacheKey, 180, async () => {
        // Leitura crua compartilhada (não por-usuário) — Visitas é a maior
        // aba do app e crescia sem parar de tamanho de cache: cada vendedor
        // pagava sua própria leitura fresca da planilha inteira, e o gate de
        // acesso ao Radar (ensureRecentVisitActivity, config.js) fazia o
        // mesmo de novo, sem compartilhar nada — com muita gente usando ao
        // mesmo tempo isso sozinho já estourava a cota da API do Sheets.
        const rawVisits = await withCache('visitas_sheet_raw', 60, () => getSheetObjects('Visitas'));
        const all = await filterByUser(rawVisits.map(normalizeVisitRow), user, 'visits');
        if (dias === 0) return all;
        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - dias);
        cutoff.setHours(0, 0, 0, 0);
        return all.filter((v) => { const d = parseDate(v['Data da Visita']); return d !== null && d >= cutoff; });
    });

    const syncReady = await hasSyncColumn('Visitas');
    if (syncReady && typeof payload.since === 'number' && payload.since > 0) {
        visits = visits.filter((v) => (v.SyncTimestamp || 0) > payload.since);
    }
    return syncReady
        ? { status: 'success', visits, scope, serverNow: requestStartedAt }
        : { status: 'success', visits, scope };
}

export async function handleGetVisitById(payload) {
    const user = await verifyUser(payload.user);
    const id = String(payload.id || '').trim();
    const visits = await withCache('v_' + user.email, 180, async () =>
        await filterByUser((await withCache('visitas_sheet_raw', 60, () => getSheetObjects('Visitas'))).map(normalizeVisitRow), user, 'visits'));
    const found = visits.find((v) => String(v.ID) === id);
    if (!found) throw new Error('Visita nao encontrada.');
    return { status: 'success', visit: found };
}

// Mesma regra do canLancarDespesas exposto pro front (dashboard.js) — sem
// isso, um payload manipulado na mão poderia gravar despesa mesmo pra quem
// a tela nunca mostra o campo.
function podeLancarDespesas(user) {
    return String(user.profile || '').trim().toLowerCase() === 'admin'
        || String(user.permDespesas || '').trim().toLowerCase() === 'sim';
}

export async function handleCreateVisit(payload) {
    const user = await verifyUser(payload.user);
    const isAdmin = String(user.profile || '').trim().toLowerCase() === 'admin';
    if (!podeLancarDespesas(user)) { payload.teveDespesas = ''; payload.valorDespesas = ''; }
    const escolhido = String(payload.vendedorGerente || '').trim();
    if (isAdmin && escolhido && escolhido.toLowerCase() !== String(user.name || '').trim().toLowerCase()) {
        // Admin registrando a visita em nome de outro vendedor/gerente —
        // mantém o nome escolhido e puxa a gerência dele da aba Vendedores.
        const vendedores = await withCache('vendedores_all', 300, () => getSheetObjects('Vendedores'));
        const match = vendedores.find((v) => String(v.NomeVendedor || '').trim().toLowerCase() === escolhido.toLowerCase());
        // Técnico sem login (aba Tecnicos), vindo da visita que o Relatório
        // de Manutenção gera: grava a grafia da lista, igual ao vendedor.
        const tecnico = match ? null : (await readTecnicos()).find((t) => t.toLowerCase() === escolhido.toLowerCase());
        payload.vendedorGerente = match ? match.NomeVendedor : (tecnico || escolhido);
        payload.gerencia = match ? (match.Gerencia || user.gerencia) : user.gerencia;
    } else {
        payload.vendedorGerente = user.name;
        payload.gerencia = user.gerencia;
    }

    const tiposVisita = Array.isArray(payload.tiposVisita) && payload.tiposVisita.length
        ? payload.tiposVisita
        : [payload.tipoVisita].filter(Boolean);
    if (!tiposVisita.length) throw new Error('Informe pelo menos um tipo de visita.');
    validateRequiredVisitFields(payload);
    // Vindo da tela "Lançar várias visitas": só quem tem a liberação.
    if (payload.lote && !canVariasVisitas(user)) {
        throw new Error('Lançar várias visitas ainda não está liberado para você. Fale com o administrador.');
    }

    await ensureVisitasGeoColumns();
    await ensureVisitasDespesasColumns();
    await ensureVisitasFotosColumn();

    // Close do Relatório de Manutenção: fecha a Open pendente do cliente em
    // vez de criar uma 2ª visita (ver fecharOpenPendenteDoCliente).
    if (payload.fecharOpenPendente && tiposVisita.length === 1) {
        const fechada = await fecharOpenPendenteDoCliente({ ...payload, tipoVisita: tiposVisita[0] }, user);
        if (fechada) return fechada;
    }

    const headers = await getHeaders('Visitas');

    // ID por timestamp (em vez de "maior ID existente + 1") evita duas visitas
    // criadas ao mesmo tempo por usuários diferentes colidirem no mesmo ID —
    // não há como travar a escrita de forma atômica via API do Sheets.
    const baseId = resolveCreateId(payload);
    const tiposToCreate = tiposVisita.slice(0, 3);
    if (payload._queueRetry) {
        const existing = await getSheetObjects('Visitas');
        const dupIds = tiposToCreate.map((_, index) => String(baseId + index))
            .filter((candidateId) => existing.some((r) => String(r.ID || '') === candidateId));
        if (dupIds.length) {
            const createdVisits = dupIds.map((dupId) => normalizeVisitRow(existing.find((r) => String(r.ID || '') === dupId)));
            return { status: 'success', visit: createdVisits[0], visits: createdVisits };
        }
    }
    // Fotos sobem DEPOIS da checagem de duplicata acima — uma retentativa
    // da fila de algo que já foi gravado não sobe as fotos de novo. As
    // mesmas fotos valem pra todas as linhas (uma por tipo de visita).
    const fotosNovas = canFotosVisita(user) && Array.isArray(payload.fotos)
        ? payload.fotos.filter(ehDataUrl).slice(0, MAX_FOTOS_VISITA) : [];
    const { ids: fotosIds, aviso: avisoFotos } = await subirFotosVisita(fotosNovas, payload.cliente);
    payload.fotosIds = fotosIds;
    delete payload.fotos;
    const createdVisits = [];
    for (const [index, tipoVisita] of tiposToCreate.entries()) {
        const nextId = String(baseId + index);
        const currentPayload = { ...payload, tipoVisita };
        await appendRow('Visitas', buildVisitRow(headers, currentPayload, nextId));
        createdVisits.push(buildVisitResponse(currentPayload, nextId));
    }

    clearCacheByPrefix(['v_', 'vp_raw', 'd_', 'visitas_sheet_raw']);
    await Promise.all(createdVisits.map((v) => logAudit(user, 'criou', 'visita', v.ID, auditDetalhesVisita(v.Cliente, v['Data da Visita']))));

    // Opcional: quem registra a visita escolhe, na hora, notificar alguém
    // sobre ela (ex.: avisar um coordenador que abriu/fechou uma
    // manutenção) — não é ligado a nenhum tipo de visita específico, é uma
    // escolha por visita.
    // notificarUsuarios (array, atual) ou notificarUsuario (string, versão
    // antiga — mantido pra não quebrar um payload já enfileirado offline
    // antes dessa mudança) — dedupe porque o picker dedupe só no front.
    const notificarUsuarios = Array.from(new Set([
        ...(Array.isArray(payload.notificarUsuarios) ? payload.notificarUsuarios : []),
        ...(payload.notificarUsuario ? [payload.notificarUsuario] : [])
    ].map((n) => String(n || '').trim()).filter(Boolean)));
    if (notificarUsuarios.length) {
        const primeira = createdVisits[0];
        // Awaited (não fire-and-forget): numa função serverless o processo
        // pode encerrar assim que a resposta sai, cortando uma promise ainda
        // pendente antes dela terminar de gravar/enviar.
        for (const nome of notificarUsuarios) {
            await sendPushToVendedor(nome, {
                title: `📋 ${user.name.split(' ')[0]} registrou uma visita`,
                body: `${primeira.Cliente || 'Cliente'} — ${tiposVisita.join(', ')}`,
                page: 'visit-detail', params: { id: primeira.ID }, tag: 'visita-' + primeira.ID, tipo: 'visita'
            });
        }
    }

    return { status: 'success', visit: createdVisits[0], visits: createdVisits, ...(avisoFotos ? { avisoFotos } : {}) };
}

export async function handleUpdateVisit(payload) {
    const user = await verifyUser(payload.user);
    const id = String(payload.id || '').trim();

    await ensureVisitasGeoColumns();
    await ensureVisitasDespesasColumns();
    await ensureVisitasFotosColumn();
    const headers = await getHeaders('Visitas');
    const rows = await getSheetObjects('Visitas');
    const rowIndex = rows.findIndex((row) => String(row.ID || '') === id);
    if (rowIndex === -1) throw new Error('Visita nao encontrada para atualizacao.');
    const current = rows[rowIndex];
    if (!userOwnsRow(current, user, 'visits')) {
        throw new Error('Você não tem permissão para editar esta visita.');
    }

    const isAdmin = String(user.profile || '').trim().toLowerCase() === 'admin';
    // Só Admin pode reatribuir o dono da visita — vendedor/gerente mandando
    // um payload manipulado não consegue mudar isso, mesmo que a tela nunca
    // exponha esse campo pra eles.
    const finalPayload = isAdmin ? payload : {
        ...payload,
        vendedorGerente: current['Vendedor/Gerente'],
        gerencia: current['Gerência'] || current['Gerencia']
    };
    // Edição nunca recaptura geolocalização (o formulário só tenta em Nova
    // Visita) — sem isso, todo "Salvar" numa visita já existente apagaria o
    // check-in original por vir undefined no payload.
    if (finalPayload.latitude === undefined) finalPayload.latitude = current.Latitude || '';
    if (finalPayload.longitude === undefined) finalPayload.longitude = current.Longitude || '';
    // Mesma lógica: quem não vê o campo (não tem PermDespesas) manda o
    // payload sem teveDespesas/valorDespesas — sem isso, editar qualquer
    // outro campo de uma visita que já tinha despesa lançada apagaria o
    // valor. Só bloqueia de verdade quando alguém SEM permissão manda um
    // valor mesmo assim (payload manipulado).
    if (finalPayload.teveDespesas === undefined || !podeLancarDespesas(user)) {
        finalPayload.teveDespesas = current.TeveDespesas || '';
        finalPayload.valorDespesas = current.ValorDespesas || '';
    }
    // O formulário de Editar não manda esses três campos (são geridos à
    // parte, por handleLinkVisitaFunil/handleLinkVisitaProposta/
    // handleToggleSinalizarVisita) — sem herdar do que já estava salvo,
    // qualquer edição comum (corrigir uma observação, por exemplo)
    // apagaria o vínculo com Funil/Proposta e a sinalização de pendência.
    if (finalPayload.funilVinculado === undefined) finalPayload.funilVinculado = current.FunilVinculado || '';
    if (finalPayload.propostaVinculada === undefined) finalPayload.propostaVinculada = current.PropostaVinculada || '';
    if (finalPayload.sinalizadaVinculo === undefined) finalPayload.sinalizadaVinculo = current.SinalizadaVinculo || '';
    validateRequiredVisitFields(finalPayload);

    // Fotos: payload sem `fotos` (edição rápida, quem não tem a permissão)
    // mantém as que já estavam. Com `fotos`: ids = as que ficam (só vale id
    // que JÁ era desta visita — não dá pra "pegar" foto de outra), data URL
    // = foto nova pra subir. O que saiu da lista é apagado do Drive se
    // nenhuma outra linha usar.
    const fotosAtuais = parseFotoIds(current.Fotos);
    let avisoFotos = '';
    let fotosRemovidas = [];
    if (finalPayload.fotos !== undefined && canFotosVisita(user)) {
        const lista = Array.isArray(finalPayload.fotos) ? finalPayload.fotos : [];
        const mantidas = lista.filter((x) => !ehDataUrl(x) && fotosAtuais.includes(String(x))).slice(0, MAX_FOTOS_VISITA);
        const novas = lista.filter(ehDataUrl).slice(0, MAX_FOTOS_VISITA - mantidas.length);
        const up = await subirFotosVisita(novas, finalPayload.cliente);
        avisoFotos = up.aviso;
        finalPayload.fotosIds = [...mantidas, ...up.ids];
        fotosRemovidas = fotosAtuais.filter((x) => !finalPayload.fotosIds.includes(x));
    } else {
        finalPayload.fotosIds = fotosAtuais;
    }
    delete finalPayload.fotos;

    await updateRow('Visitas', rowIndex + 2, buildVisitRow(headers, finalPayload, id));
    clearCacheByPrefix(['v_', 'vp_raw', 'd_', 'visitas_sheet_raw']);
    if (fotosRemovidas.length) await apagarFotosOrfas(fotosRemovidas, rows, rowIndex);
    const dataVisitaLog = formatDateFromInput(finalPayload.dataVisita) || current['Data da Visita'] || '';
    await logAudit(user, 'editou', 'visita', id, auditDetalhesVisita(finalPayload.cliente, dataVisitaLog));
    return { status: 'success', visit: buildVisitResponse(finalPayload, id), ...(avisoFotos ? { avisoFotos } : {}) };
}

// ── Open/Close ─────────────────────────────────────────────────────────
// "Open X" = chamado aberto (ex.: manutenção passada pro técnico); "Close
// X" = chamado resolvido. Antes cada um virava uma visita própria do mesmo
// cliente; agora a Open é fechada no lugar: vira Close, com a data do
// fechamento, e a observação guarda quando foi aberta. Uma visita só.
// Os tipos vêm de Admin → Listas (texto livre), então o par é achado pela
// "família": o nome sem a palavra open/close, ignorando maiúscula, acento e
// hífen ("Open Manutenção" ↔ "CLOSE-MANUTENÇÃO" → "manutencao").
const chaveTexto = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const RE_OPEN_CLOSE = /(^| )(open|close)( |$)/;

export function ladoOpenClose(tipo) {
    const k = chaveTexto(tipo);
    const m = k.match(RE_OPEN_CLOSE);
    if (!m) return null;
    return { lado: m[2], familia: k.replace(RE_OPEN_CLOSE, ' ').trim() };
}

// Nome do Close que fecha esta Open: o da lista oficial (TiposVisita)
// quando existe; senão troca a palavra mantendo a grafia ("OPEN" → "CLOSE").
async function tipoCloseDe(tipoOpen) {
    const alvo = ladoOpenClose(tipoOpen);
    const tipos = await withCache('tipos_visita_lista', 300, () => getSheetObjects('TiposVisita')).catch(() => []);
    const oficial = tipos.map((r) => String(r.Tipo || '').trim()).find((t) => {
        const l = ladoOpenClose(t);
        return l && l.lado === 'close' && alvo && l.familia === alvo.familia;
    });
    if (oficial) return oficial;
    return String(tipoOpen || '').replace(/open/i, (w) => (w === 'OPEN' ? 'CLOSE' : w === 'open' ? 'close' : 'Close'));
}

// Muda a linha da Open no lugar (mesmo padrão de linkVisitaCampo: só as
// colunas que mudam, o resto da linha fica como estava).
async function fecharLinhaOpen(headers, rows, rowIndex, { data, horario, motivo, nota = '' }) {
    const current = rows[rowIndex];
    const dataAbertura = String(current['Data da Visita'] || '').trim();
    const tipoClose = await tipoCloseDe(current['Tipo da Visita']);
    const obsKey = headers.includes('Observação') ? 'Observação' : 'Observacao';
    const obsAtual = String(current[obsKey] || '').trim();
    const linha = `${data} - 🔒 ${motivo}${dataAbertura ? ` (aberta em ${dataAbertura})` : ''}.`;
    // Comentário do fechamento (opcional, digitado no "Fechar"): linha
    // própria, no mesmo formato "DD/MM/AAAA - texto" das outras anotações.
    const notaLimpa = String(nota || '').trim();
    const novaObs = [linha, notaLimpa ? `${data} - ${notaLimpa}` : '', obsAtual].filter(Boolean).join('\n');
    ensureTextLength(novaObs, 'Observação');

    current['Tipo da Visita'] = tipoClose;
    current['Data da Visita'] = data;
    ['Horário', 'Horario'].forEach((h) => { if (headers.includes(h)) current[h] = horario; });
    current[obsKey] = novaObs;
    if (headers.includes('SyncTimestamp')) current.SyncTimestamp = Date.now();
    await updateRow('Visitas', rowIndex + 2, headers.map((h) => (current[h] !== undefined && current[h] !== null ? current[h] : '')));
    clearCacheByPrefix(['v_', 'vp_raw', 'd_', 'visitas_sheet_raw']);
    return { visit: normalizeVisitRow(current), dataAbertura };
}

// Data/hora do fechamento: a do aparelho (vem no payload — numa ação que
// ficou na fila offline, vale o momento do toque, não o do envio); sem
// isso, agora no horário de Brasília.
function momentoFechamento(payload) {
    const agora = new Date();
    const data = /^\d{2}\/\d{2}\/\d{4}$/.test(String(payload.dataFechamento || '')) ? payload.dataFechamento : formatDate(agora);
    const horario = /^\d{2}:\d{2}$/.test(String(payload.horario || '')) ? payload.horario : formatTime(agora);
    return { data, horario };
}

// Botão "Fechar (Close)" numa visita Open.
export async function handleFecharVisitaOpen(payload) {
    const user = await verifyUser(payload.user);
    const id = String(payload.id || '').trim();
    if (!id) throw new Error('Visita não informada.');

    const headers = await getHeaders('Visitas');
    const rows = await getSheetObjects('Visitas');
    const rowIndex = rows.findIndex((row) => String(row.ID || '') === id);
    if (rowIndex === -1) throw new Error('Visita não encontrada.');
    const current = rows[rowIndex];
    if (!userOwnsRow(current, user, 'visits')) throw new Error('Você não tem permissão para editar esta visita.');

    const lado = ladoOpenClose(current['Tipo da Visita']);
    // Já é Close: retentativa da fila offline (a 1ª chegou, a resposta se
    // perdeu) ou outro aparelho fechou antes. Nada a fazer.
    if (lado && lado.lado === 'close') return { status: 'success', visit: normalizeVisitRow(current), jaFechada: true };
    if (!lado) throw new Error('Só dá pra fechar uma visita do tipo Open.');

    const { data, horario } = momentoFechamento(payload);
    const { visit } = await fecharLinhaOpen(headers, rows, rowIndex, { data, horario, motivo: 'Fechada (Close)', nota: payload.nota });
    await logAudit(user, 'fechou', 'visita', id, auditDetalhesVisita(visit.Cliente, data));
    return { status: 'success', visit };
}

// Visita Close vinda do Relatório de Manutenção (createVisit com
// fecharOpenPendente): se o cliente tem uma Open pendente da mesma família,
// fecha ela em vez de criar outra visita. "Pendente" = Open dos últimos 90
// dias sem nenhuma Close do mesmo cliente/família no mesmo dia ou depois —
// as Opens antigas, de antes dessa mudança, foram fechadas com uma visita
// Close separada e não podem ser mexidas de novo. Mais de uma pendente:
// fecha a mais recente (as outras continuam com o botão Fechar). Devolve
// null quando não há o que fechar (aí a visita é criada como sempre foi).
async function fecharOpenPendenteDoCliente(payload, user) {
    const alvo = ladoOpenClose(payload.tipoVisita);
    const kCliente = chaveTexto(payload.cliente);
    if (!alvo || alvo.lado !== 'close' || !kCliente) return null;

    const headers = await getHeaders('Visitas');
    const rows = await getSheetObjects('Visitas');
    const motivo = String(payload.fecharOpenMotivo || 'Fechada (Close)').trim().slice(0, 200);
    const { data, horario } = momentoFechamento({ dataFechamento: formatDateFromInput(payload.dataVisita), horario: payload.horario });

    const doCliente = rows.map((r, i) => ({ r, i })).filter(({ r }) => chaveTexto(r.Cliente) === kCliente);
    const daFamilia = (r, ladoQuerido) => {
        const l = ladoOpenClose(r['Tipo da Visita']);
        return !!l && l.lado === ladoQuerido && l.familia === alvo.familia;
    };

    // Retentativa da fila: a 1ª tentativa já fechou a Open e a resposta se
    // perdeu. A linha que ela escreveu tem esta marca (data + motivo).
    if (payload._queueRetry) {
        const marca = `${data} - 🔒 ${motivo}`;
        const feita = doCliente.find(({ r }) => daFamilia(r, 'close') && String(r['Observação'] || r.Observacao || '').includes(marca));
        if (feita) {
            const visit = normalizeVisitRow(feita.r);
            return { status: 'success', visit, visits: [visit], fechouOpen: { id: visit.ID, dataAbertura: '' } };
        }
    }

    const dia = (r) => { const d = parseDate(r['Data da Visita']); return d ? d.getTime() : null; };
    const diasCloses = doCliente.filter(({ r }) => daFamilia(r, 'close')).map(({ r }) => dia(r)).filter((t) => t !== null);
    const limite = Date.now() - 90 * 86400000;
    const pendente = doCliente
        .filter(({ r }) => {
            if (!daFamilia(r, 'open')) return false;
            const t = dia(r);
            if (t === null || t < limite) return false;
            if (diasCloses.some((c) => c >= t)) return false;
            return userOwnsRow(r, user, 'visits');
        })
        .sort((a, b) => dia(b.r) - dia(a.r))[0];
    if (!pendente) return null;

    const { visit, dataAbertura } = await fecharLinhaOpen(headers, rows, pendente.i, { data, horario, motivo });
    await logAudit(user, 'fechou', 'visita', visit.ID, auditDetalhesVisita(visit.Cliente, data));
    return { status: 'success', visit, visits: [visit], fechouOpen: { id: visit.ID, dataAbertura } };
}

export async function handleDeleteVisit(payload) {
    const user = await ensureCanDelete(payload.user);
    const id = String(payload.id || '').trim();

    const rows = await getSheetObjects('Visitas');
    const rowIndex = rows.findIndex((row) => String(row.ID || '') === id);
    if (rowIndex === -1) throw new Error('Visita nao encontrada para exclusao.');
    if (!userOwnsRow(rows[rowIndex], user, 'visits')) {
        throw new Error('Você não tem permissão para apagar esta visita.');
    }
    const cliente = rows[rowIndex].Cliente || '';
    const dataVisitaDel = rows[rowIndex]['Data da Visita'] || '';

    await deleteRow('Visitas', rowIndex + 2);
    clearCacheByPrefix(['v_', 'vp_raw', 'd_', 'visitas_sheet_raw']);
    const fotosDaVisita = parseFotoIds(rows[rowIndex].Fotos);
    if (fotosDaVisita.length) await apagarFotosOrfas(fotosDaVisita, rows, rowIndex);
    await logAudit(user, 'apagou', 'visita', id, auditDetalhesVisita(cliente, dataVisitaDel));
    return { status: 'success', message: 'Visita apagada.' };
}

// Vincular/desvincular manualmente uma Visita a uma oportunidade do Funil
// OU a uma Proposta (mesmo padrão de FunilVinculado↔Proposta, ver
// lib/handlers/funil.js e proposals.js) — pedido pra quando o match
// automático por cliente+foco (funilItemFor/propostaItemFor, funilLink.js)
// não acha por causa de grafia diferente. Mutação direta na linha (não
// passa por buildVisitRow/validateRequired), senão um payload mínimo
// {id, funilVinculado} apagaria o resto dos campos da visita ao
// reconstruir a linha inteira a partir de um payload parcial.
async function linkVisitaCampo(payload, coluna) {
    const user = await verifyUser(payload.user);
    const id = String(payload.id || '').trim();
    if (!id) throw new Error('Visita não informada.');

    await ensureVisitasFunilColumn();
    const headers = await getHeaders('Visitas');
    const rows = await getSheetObjects('Visitas');
    const rowIndex = rows.findIndex((row) => String(row.ID || '') === id);
    if (rowIndex === -1) throw new Error('Visita não encontrada.');

    const current = rows[rowIndex];
    const valor = String(payload[coluna === 'FunilVinculado' ? 'funilVinculado' : 'propostaVinculada'] ?? '').trim();
    current[coluna] = valor;
    // Vincular (não desvincular) já resolve o que a sinalização pedia —
    // some sozinha da lista de pendências do Início (ver
    // handleGetVisitasSinalizadas), em vez de exigir que o usuário ainda
    // desmarque manualmente uma visita que já tratou.
    if (valor) current.SinalizadaVinculo = '';
    await updateRow('Visitas', rowIndex + 2, headers.map((h) => (current[h] !== undefined ? current[h] : '')));
    clearCacheByPrefix(['v_', 'vp_raw', 'd_', 'visitas_sheet_raw']);
    await logAudit(user, valor ? 'vinculou' : 'desvinculou', 'visita', id, auditDetalhesVisita(current.Cliente, current['Data da Visita']));
    return { status: 'success' };
}

export async function handleLinkVisitaFunil(payload) {
    return linkVisitaCampo(payload, 'FunilVinculado');
}

export async function handleLinkVisitaProposta(payload) {
    return linkVisitaCampo(payload, 'PropostaVinculada');
}

// Liga/desliga o sinalizador de "preciso vincular essa visita a uma
// Proposta/Funil depois" — ao contrário do vínculo em si, não some sozinho
// quando um vínculo é feito (às vezes a visita precisa dos dois, Proposta E
// Funil, e sumir cedo demais esconderia a segunda pendência); quem desliga é
// sempre o próprio usuário, na hora que decidir que já tratou.
export async function handleToggleSinalizarVisita(payload) {
    const user = await verifyUser(payload.user);
    const id = String(payload.id || '').trim();
    if (!id) throw new Error('Visita não informada.');

    await ensureVisitasFunilColumn();
    const headers = await getHeaders('Visitas');
    const rows = await getSheetObjects('Visitas');
    const rowIndex = rows.findIndex((row) => String(row.ID || '') === id);
    if (rowIndex === -1) throw new Error('Visita não encontrada.');

    const current = rows[rowIndex];
    const ligar = !!payload.sinalizada;
    current.SinalizadaVinculo = ligar ? new Date().toISOString() : '';
    await updateRow('Visitas', rowIndex + 2, headers.map((h) => (current[h] !== undefined ? current[h] : '')));
    clearCacheByPrefix(['v_', 'vp_raw', 'd_', 'visitas_sheet_raw']);
    await logAudit(user, ligar ? 'sinalizou para vincular' : 'desmarcou sinalização', 'visita', id, auditDetalhesVisita(current.Cliente, current['Data da Visita']));
    return { status: 'success', sinalizadaVinculo: current.SinalizadaVinculo };
}

// Lista enxuta (só o essencial pra um card do Início) das visitas
// sinalizadas. Fica de fora quem já tem Funil OU Proposta vinculado — isso
// já conta como "tratei essa pendência" (linkVisitaCampo também limpa a
// sinalização sozinha ao vincular, mas esse filtro aqui é o que garante
// que uma visita vinculada ANTES dessa limpeza existir também pare de
// aparecer, sem precisar de nenhuma migração nos dados antigos).
export async function handleGetVisitasSinalizadas(payload) {
    const user = await verifyUser(payload.user);
    const rawVisits = await withCache('visitas_sheet_raw', 60, () => getSheetObjects('Visitas'));
    const visiveis = await filterByUser(rawVisits.map(normalizeVisitRow), user, 'visits');
    const pendentes = visiveis
        .filter((v) => v.SinalizadaVinculo && !v.FunilVinculado && !v.PropostaVinculada)
        .sort((a, b) => new Date(a.SinalizadaVinculo) - new Date(b.SinalizadaVinculo));
    return {
        status: 'success',
        visitas: pendentes.map((v) => ({
            id: v.ID,
            cliente: v.Cliente,
            cidade: v.Cidade,
            vendedorGerente: v['Vendedor/Gerente'],
            dataVisita: v['Data da Visita'],
            sinalizadaVinculo: v.SinalizadaVinculo
        }))
    };
}
