import { getSheetObjects, getHeaders, appendRow, updateRow, deleteRow, withCache, clearCacheByPrefix } from '../sheets.js';
import { verifyUser, filterByUser, hasSyncColumn, parseDate, formatDateFromInput, userOwnsRow, resolveCreateId, ensureTextLength } from '../common.js';
import { ensureCanDelete } from './config.js';
import { logAudit } from '../audit.js';
import { sendPushToVendedor } from './push.js';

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
        'ValorDespesas': payload.teveDespesas === 'Sim' ? (payload.valorDespesas || '') : ''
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
        payload.vendedorGerente = match ? match.NomeVendedor : escolhido;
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

    await ensureVisitasGeoColumns();
    await ensureVisitasDespesasColumns();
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

    return { status: 'success', visit: createdVisits[0], visits: createdVisits };
}

export async function handleUpdateVisit(payload) {
    const user = await verifyUser(payload.user);
    const id = String(payload.id || '').trim();

    await ensureVisitasGeoColumns();
    await ensureVisitasDespesasColumns();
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

    await updateRow('Visitas', rowIndex + 2, buildVisitRow(headers, finalPayload, id));
    clearCacheByPrefix(['v_', 'vp_raw', 'd_', 'visitas_sheet_raw']);
    const dataVisitaLog = formatDateFromInput(finalPayload.dataVisita) || current['Data da Visita'] || '';
    await logAudit(user, 'editou', 'visita', id, auditDetalhesVisita(finalPayload.cliente, dataVisitaLog));
    return { status: 'success', visit: buildVisitResponse(finalPayload, id) };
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
