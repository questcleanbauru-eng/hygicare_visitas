import { getSheetObjects, getHeaders, getSheetWithHeaders, appendRow, updateRow, deleteRow, deleteRows, withCache, clearCacheByPrefix } from '../sheets.js';
import { verifyUser, ensureAdmin, filterByUser, hasSyncColumn, parseDate, formatDate, formatDateFromInput, userOwnsRow, resolveCreateId, ensureTextLength } from '../common.js';
import { ensureCanDelete, ensureCanCreateProposalFunil } from './config.js';
import { logAudit } from '../audit.js';

// Compara ignorando acento/caixa/espaço nas pontas — a aba Funil tem
// cabeçalhos irregulares ("Comentários" com acento, "Atualizacao" sem,
// "ATUAÇÃO" em caixa alta). Sem normalizar acento, findKey(['Comentarios'])
// não achava a coluna "Comentários" e a lista vinha sempre sem comentário
// (o normalizeFunilRow do create/update já tolerava, então só a LISTA
// perdia o dado — daí "some ao recarregar").
function normHeader(value) {
    return String(value || '')
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .trim().toLowerCase();
}

function findKey(headers, candidates) {
    const norm = headers.map(normHeader);
    for (const c of candidates) {
        const idx = norm.indexOf(normHeader(c));
        if (idx > -1) return headers[idx];
    }
    return null;
}

// A aba Funil nunca teve a coluna Atualizacao de verdade — create/update já
// tentavam gravar nela (current[atualizKey] = ...), mas como headers.map()
// só escreve nas colunas que existem de fato, o valor era calculado e
// descartado silenciosamente. Acrescenta a coluna uma vez (mesmo padrão de
// evolução de schema do Radar); withCache evita bater na API a cada
// create/update depois que a coluna já existe.
async function ensureFunilAtualizacaoColumn() {
    await withCache('funil_headers_ensured', 600, async () => {
        const headers = await getHeaders('Funil');
        const missing = ['Atualizacao', 'MotivoPerda', 'FunilDiversey', 'PropostaVinculada', 'NaoDuplicado'].filter((h) => !headers.includes(h));
        if (missing.length) {
            await updateRow('Funil', 1, [...headers, ...missing]);
        }
        return true;
    });
}

// Lê o funil resolvendo os nomes de coluna reais uma vez (evita depender de
// grafias diferentes entre "Atualizacao"/"ATUALIZACAO"/etc.). Exportado
// porque o dashboard também precisa (sem filtro de dias).
export async function readFunilRows(user, dias) {
    // Cache compartilhado (não por-usuário) — quem chama isso (ex.: dashboard)
    // costumava envolver a função inteira num cache por-email, o que só
    // evitava reprocessar em JS mas deixava a leitura da planilha em si sem
    // cache nenhum: com N vendedores ativos, N leituras da mesma aba Funil
    // dentro da mesma janela. Aqui a leitura em si é compartilhada; o filtro
    // por usuário (abaixo) continua rodando fresco a cada chamada — é só
    // processamento em memória, não custa requisição nenhuma.
    const { headers, rows } = await withCache('funil_sheet_raw', 60, () => getSheetWithHeaders('Funil'));
    if (!headers.length) return [];

    const key = {
        id: findKey(headers, ['Id', 'ID']),
        data: findKey(headers, ['Data', 'DATA']),
        ativ: findKey(headers, ['Ativo', 'ATIVO']),
        stat: findKey(headers, ['Status', 'STATUS']),
        vend: findKey(headers, ['Vendedor', 'VENDEDOR']),
        cli: findKey(headers, ['Cliente', 'CLIENTE']),
        cid: findKey(headers, ['Cidade', 'CIDADE']),
        foco: findKey(headers, ['Foco', 'FOCO']),
        atua: findKey(headers, ['Atuacao', 'ATUACAO']),
        apli: findKey(headers, ['Aplicacao', 'APLICACAO']),
        equip: findKey(headers, ['Equipamentos', 'EQUIPAMENTOS']),
        ger: findKey(headers, ['Gerencia', 'GERENCIA']),
        vl: findKey(headers, ['Vl Mensal', 'VL MENSAL R$', 'Valor Mensal']),
        conc: findKey(headers, ['Conclusao', 'CONCLUSAO']),
        inf: findKey(headers, ['Inf Importantes', 'INF IMPORTANTES']),
        com: findKey(headers, ['Comentarios', 'COMENTARIOS']),
        atualiz: findKey(headers, ['Atualizacao', 'ATUALIZACAO']),
        motivoPerda: findKey(headers, ['MotivoPerda', 'MOTIVOPERDA']),
        diversey: findKey(headers, ['FunilDiversey', 'FUNILDIVERSEY', 'Funil Diversey']),
        propVinc: findKey(headers, ['PropostaVinculada', 'PROPOSTAVINCULADA']),
        naoDup: findKey(headers, ['NaoDuplicado', 'NAODUPLICADO']),
        sync: findKey(headers, ['SyncTimestamp', 'SYNCTIMESTAMP'])
    };

    const v = (row, k) => (k ? (row[k] ?? '') : '');
    const s = (row, k) => String(v(row, k) || '');

    const parsed = rows.map((row) => {
        const dataVal = v(row, key.data);
        const atualizVal = v(row, key.atualiz);
        return {
            id: s(row, key.id),
            data: String(dataVal || ''),
            atualizacao: String(atualizVal || dataVal || ''),
            ativo: s(row, key.ativ),
            status: s(row, key.stat),
            vendedor: s(row, key.vend),
            cliente: s(row, key.cli),
            cidade: s(row, key.cid),
            foco: s(row, key.foco),
            atuacao: s(row, key.atua),
            aplicacao: s(row, key.apli),
            equipamentos: s(row, key.equip),
            gerencia: s(row, key.ger),
            vlMensal: s(row, key.vl),
            conclusao: String(v(row, key.conc) || ''),
            infImportantes: s(row, key.inf),
            comentarios: s(row, key.com),
            motivoPerda: s(row, key.motivoPerda),
            funilDiversey: /^s/i.test(s(row, key.diversey)) ? 'Sim' : '',
            propostaVinculada: s(row, key.propVinc),
            naoDuplicado: s(row, key.naoDup),
            syncTimestamp: Number(v(row, key.sync)) || 0
        };
    });

    const filtered = await filterByUser(parsed, user, 'funil');
    if (!dias || dias === 0) return filtered;
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - dias);
    cutoff.setHours(0, 0, 0, 0);
    return filtered.filter((r) => { const d = parseDate(r.data); return d !== null && d >= cutoff; });
}

function buildFunilRowData(headers, fields) {
    return headers.map((h) => {
        // normHeader (não só toLowerCase/trim) — mesma causa do comentKey em
        // handleUpdateFunil: header real "Comentários" com acento não batia
        // contra a chave literal fields.Comentarios (sem acento), então um
        // Funil criado com comentário (ex.: "Duplicar") nascia sem ele.
        const matchKey = Object.keys(fields).find((k) => normHeader(k) === normHeader(h));
        return matchKey !== undefined ? fields[matchKey] : '';
    });
}

function colunaTolerante(row, alvo) {
    return Object.keys(row).find((k) => String(k).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '') === alvo);
}

export function normalizeFunilRow(row) {
    const dataVal = row['Data'] || row['DATA'] || '';
    const atualizVal = row['Atualizacao'] || row['Atualização'] || row['ATUALIZACAO'] || '';
    // Busca tolerante (ignora acento/espaço/caixa) em vez de só 2 variantes
    // fixas — essa função monta a RESPOSTA de handleCreateFunil/
    // handleUpdateFunil, que o front usa pra SUBSTITUIR o registro inteiro
    // em state.funil (ver openFunilQuickPanel/showEditFunilForm). Se a
    // coluna real tiver uma grafia que as 2 variantes fixas não cobrem,
    // essa resposta volta com naoDuplicado vazio e apaga (no cliente) um
    // "Não é duplicado" marcado antes, mesmo a planilha estando correta —
    // foi exatamente isso que fazia o aviso de duplicado voltar depois de
    // qualquer edição seguinte no registro.
    const naoDupKey = Object.keys(row).find((k) => k.toLowerCase().replace(/[^a-z]/g, '') === 'naoduplicado');
    return {
        id: String(row['Id'] || row['ID'] || ''),
        data: String(dataVal || ''),
        atualizacao: String(atualizVal || dataVal || ''),
        ativo: String(row['Ativo'] || row['ATIVO'] || ''),
        status: String(row['Status'] || row['STATUS'] || ''),
        vendedor: String(row['Vendedor'] || row['VENDEDOR'] || ''),
        cliente: String(row['Cliente'] || row['CLIENTE'] || ''),
        cidade: String(row['Cidade'] || row['CIDADE'] || ''),
        foco: String(row['Foco'] || row['FOCO'] || ''),
        atuacao: String(row['Atuacao'] || row['ATUACAO'] || row['Área de Atuação'] || row['Area de Atuacao'] || ''),
        aplicacao: String(row['Aplicacao'] || row['APLICACAO'] || row['Aplicação'] || ''),
        equipamentos: String(row['Equipamentos'] || row['EQUIPAMENTOS'] || ''),
        gerencia: String(row['Gerencia'] || row['GERENCIA'] || row['Gerência'] || ''),
        vlMensal: String(row['Vl Mensal'] || row['VL MENSAL R$'] || row['Vl Mensal R$'] || row['Valor Mensal'] || ''),
        conclusao: String(row['Conclusao'] || row['CONCLUSAO'] || row['Conclusão'] || ''),
        // Casa o cabeçalho sem acento/caixa/espaço (igual ao findKey da
        // lista): com nome exato, um "COMENTÁRIOS" na planilha fazia a
        // campanha abrir sem o histórico — e salvar por cima dele.
        infImportantes: String(row[colunaTolerante(row, 'infimportantes')] || ''),
        comentarios: String(row[colunaTolerante(row, 'comentarios')] || ''),
        motivoPerda: String(row['MotivoPerda'] || row['MOTIVOPERDA'] || ''),
        funilDiversey: /^s/i.test(String(row['FunilDiversey'] || row['FUNILDIVERSEY'] || row['Funil Diversey'] || '')) ? 'Sim' : '',
        naoDuplicado: String((naoDupKey ? row[naoDupKey] : '') || ''),
        syncTimestamp: Number(row['SyncTimestamp'] || row['SYNCTIMESTAMP'] || 0)
    };
}

export async function handleGetFunil(payload) {
    const requestStartedAt = Date.now();
    const user = await verifyUser(payload.user);
    const dias = typeof payload.dias === 'number' ? payload.dias : (typeof payload.meses === 'number' ? payload.meses * 30 : 30);
    const scope = dias === 0 ? 'all' : dias + 'd';
    const cacheKey = dias === 0 ? 'f_' + user.email + '_all' : 'f_' + user.email + '_' + dias + 'd';

    let rows = await withCache(cacheKey, 180, () => readFunilRows(user, dias));

    const syncReady = await hasSyncColumn('Funil');
    if (syncReady && typeof payload.since === 'number' && payload.since > 0) {
        rows = rows.filter((r) => (r.syncTimestamp || 0) > payload.since);
    }
    return syncReady
        ? { status: 'success', funil: rows, scope, serverNow: requestStartedAt }
        : { status: 'success', funil: rows, scope };
}

export async function handleGetFunilById(payload) {
    const user = await verifyUser(payload.user);
    const id = String(payload.id || '').trim();
    const rows = await withCache('f_' + user.email, 180, () => readFunilRows(user));
    const found = rows.find((r) => String(r.id) === id);
    if (!found) throw new Error('Registro nao encontrado.');
    return { status: 'success', funil: found };
}

export async function handleCreateFunil(payload) {
    const user = await ensureCanCreateProposalFunil(payload.user);
    if (!payload.cliente) throw new Error('Cliente e obrigatorio.');
    ensureTextLength(payload.infImportantes, 'Informações importantes');
    ensureTextLength(payload.comentarios, 'Comentários');

    await ensureFunilAtualizacaoColumn();
    const headers = await getHeaders('Funil');
    // ID por timestamp evita colisão entre dois registros criados ao mesmo
    // tempo por usuários diferentes (Sheets API não tem escrita atômica).
    const id = resolveCreateId(payload);
    if (payload._queueRetry) {
        const existing = await getSheetObjects('Funil');
        const dup = existing.find((r) => String(r.Id || r.ID || '') === String(id));
        if (dup) return { status: 'success', funil: normalizeFunilRow(dup) };
    }
    const today = formatDate(new Date());

    // Admin pode lançar o Funil em nome de outro vendedor (igual à Nova
    // Visita) — mantém o nome escolhido e puxa a gerência dele da aba
    // Vendedores; qualquer outro perfil continua travado no próprio nome.
    const isAdmin = String(user.profile || '').trim().toLowerCase() === 'admin';
    const escolhido = String(payload.vendedor || '').trim();
    let vendedorFinal = user.name;
    let gerenciaFinal = user.gerencia;
    if (isAdmin && escolhido && escolhido.toLowerCase() !== String(user.name || '').trim().toLowerCase()) {
        const vendedores = await withCache('vendedores_all', 300, () => getSheetObjects('Vendedores'));
        const match = vendedores.find((v) => String(v.NomeVendedor || '').trim().toLowerCase() === escolhido.toLowerCase());
        vendedorFinal = match ? match.NomeVendedor : escolhido;
        gerenciaFinal = match ? (match.Gerencia || user.gerencia) : user.gerencia;
    }

    const fields = {
        'Id': id,
        'Data': today,
        'Atualizacao': today,
        'Ativo': 'Sim',
        'Status': payload.status || 'IDENTIFICAR',
        'Vendedor': vendedorFinal,
        'Cliente': payload.cliente,
        'Cidade': payload.cidade || '',
        'Foco': payload.foco || '',
        'Atuacao': payload.atuacao || '',
        'Aplicacao': payload.aplicacao || '',
        'Equipamentos': payload.equipamentos || '',
        'Gerencia': gerenciaFinal,
        'Vl Mensal': payload.vlMensal || '',
        'Conclusao': payload.conclusao ? formatDateFromInput(payload.conclusao) : '',
        'Inf Importantes': payload.infImportantes || '',
        'Comentarios': payload.comentarios || '',
        'FunilDiversey': payload.funilDiversey === 'Sim' ? 'Sim' : '',
        'SyncTimestamp': Date.now()
    };

    await appendRow('Funil', buildFunilRowData(headers, fields));
    clearCacheByPrefix(['f_', 'd_', 'funil_sheet_raw']);
    await logAudit(user, 'criou', 'funil', id, payload.cliente);
    return { status: 'success', funil: normalizeFunilRow(fields) };
}

export async function handleUpdateFunil(payload) {
    const user = await verifyUser(payload.user);
    const id = String(payload.id || '').trim();

    await ensureFunilAtualizacaoColumn();
    const headers = await getHeaders('Funil');
    const rows = await getSheetObjects('Funil');
    const rowIndex = rows.findIndex((r) => String(r.Id || r.ID || '') === id);
    if (rowIndex === -1) throw new Error('Registro nao encontrado para atualizacao.');

    const current = rows[rowIndex];
    // findKey/normHeader (acima) em vez de comparar Object.keys(current) na
    // unha: a mesma causa documentada ali ("Comentários" com acento,
    // "Atualizacao" sem) quebrava a ESCRITA aqui — o find() batia só contra
    // ASCII puro (`[^a-z]` apaga o acento em vez de normalizar, "comentários"
    // virava "comentrios" ≠ "comentarios"), não achava a coluna de verdade,
    // caía no fallback literal, e current['Comentarios'] virava uma chave
    // fantasma que o updateRow (headers.map) nunca escrevia na planilha —
    // status/data salvavam, o comentário digitado sumia sem erro nenhum.
    const statusKey = findKey(headers, ['Status', 'STATUS']) || 'Status';
    // Guardado antes de qualquer campo ser sobrescrito abaixo — é o único
    // jeito de saber, na hora de logar, qual era o status ANTES da edição
    // (current[statusKey] já viraria o novo valor depois da linha que
    // aplica payload.status).
    const statusAnterior = current[statusKey];
    const vlKey = findKey(headers, ['Vl Mensal', 'VL MENSAL R$', 'Valor Mensal']) || 'Vl Mensal';
    const conclusaoKey = findKey(headers, ['Conclusao', 'CONCLUSAO']) || 'Conclusao';
    const infKey = findKey(headers, ['Inf Importantes', 'INF IMPORTANTES']) || 'Inf Importantes';
    const comentKey = findKey(headers, ['Comentarios', 'COMENTARIOS']) || 'Comentarios';
    const atualizKey = findKey(headers, ['Atualizacao', 'ATUALIZACAO']) || 'Atualizacao';
    const motivoPerdaKey = findKey(headers, ['MotivoPerda', 'MOTIVOPERDA']) || 'MotivoPerda';
    const syncKey = findKey(headers, ['SyncTimestamp', 'SYNCTIMESTAMP']) || 'SyncTimestamp';
    const propostaVinculadaKey = findKey(headers, ['PropostaVinculada', 'PROPOSTAVINCULADA']) || 'PropostaVinculada';
    const vendedorKeyForOwnership = Object.keys(current).find((k) => k.toLowerCase() === 'vendedor') || 'Vendedor';
    const gerenciaKeyForOwnership = Object.keys(current).find((k) => k.toLowerCase() === 'gerencia') || 'Gerencia';
    if (!userOwnsRow({ Vendedor: current[vendedorKeyForOwnership], Gerencia: current[gerenciaKeyForOwnership] }, user, 'funil')) {
        throw new Error('Você não tem permissão para editar este registro.');
    }
    ensureTextLength(payload.infImportantes, 'Informações importantes');
    ensureTextLength(payload.comentarios, 'Comentários');
    ensureTextLength(payload.motivoPerda, 'Motivo da perda');
    if (payload.status === 'PERDIDO' && !String(payload.motivoPerda || current[motivoPerdaKey] || '').trim()) {
        throw new Error('Informe o motivo da perda.');
    }

    if (payload.status !== undefined) current[statusKey] = payload.status;
    if (payload.vlMensal !== undefined) current[vlKey] = payload.vlMensal;
    if (payload.conclusao !== undefined) current[conclusaoKey] = payload.conclusao ? formatDateFromInput(payload.conclusao) : '';
    if (payload.infImportantes !== undefined) current[infKey] = payload.infImportantes;
    // Só sobrescreve se vier algo de verdade — diferente dos outros campos
    // aqui, um envio vazio nunca deve apagar comentário já existente. Era
    // exatamente isso que perdia comentário na campanha de atualização:
    // quem só mexia no status e não digitava nada novo mandava a caixa de
    // texto reduzida a "" (o cabeçalho "dd/mm/aaaa - " sozinho é removido
    // por stripEmptyDatedLine), e esse "" apagava o histórico acumulado.
    if (payload.comentarios) current[comentKey] = payload.comentarios;
    if (payload.motivoPerda !== undefined) current[motivoPerdaKey] = payload.motivoPerda;
    // Vínculo com Proposta (ver handleUpdateProposal/FunilVinculado) — string
    // vazia é uma decisão explícita de "desvincular", por isso undefined (não
    // truthy) é o que decide se mexe ou não.
    if (payload.propostaVinculada !== undefined) current[propostaVinculadaKey] = payload.propostaVinculada;
    // "Funil Diversey" — etiqueta de acompanhar de perto; qualquer dono do
    // registro pode marcar/desmarcar (não é campo travado pra admin).
    if (payload.funilDiversey !== undefined) {
        const diverseyKey = Object.keys(current).find((k) => k.toLowerCase().replace(/[^a-z]/g, '') === 'funildiversey') || 'FunilDiversey';
        current[diverseyKey] = payload.funilDiversey === 'Sim' ? 'Sim' : '';
    }

    // Admin pode editar todos os campos (mesmo padrão já usado em Visitas e
    // Propostas) — checado no servidor via user.profile, não confiando em
    // flag vinda do cliente.
    if (String(user.profile || '').trim().toLowerCase() === 'admin') {
        const clienteKey = Object.keys(current).find((k) => k.toLowerCase() === 'cliente') || 'Cliente';
        const cidadeKey = Object.keys(current).find((k) => k.toLowerCase() === 'cidade') || 'Cidade';
        const vendedorKey = Object.keys(current).find((k) => k.toLowerCase() === 'vendedor') || 'Vendedor';
        const gerenciaKey = Object.keys(current).find((k) => k.toLowerCase() === 'gerencia') || 'Gerencia';
        const focoKey = Object.keys(current).find((k) => k.toLowerCase() === 'foco') || 'Foco';
        const atuacaoKey = Object.keys(current).find((k) => k.toLowerCase() === 'atuacao') || 'Atuacao';
        const aplicacaoKey = Object.keys(current).find((k) => k.toLowerCase() === 'aplicacao') || 'Aplicacao';
        const equipamentosKey = Object.keys(current).find((k) => k.toLowerCase() === 'equipamentos') || 'Equipamentos';
        const dataKey = Object.keys(current).find((k) => k.toLowerCase() === 'data') || 'Data';
        const ativoKey = Object.keys(current).find((k) => k.toLowerCase() === 'ativo') || 'Ativo';

        if (payload.cliente) current[clienteKey] = payload.cliente;
        if (payload.cidade) current[cidadeKey] = payload.cidade;
        if (payload.vendedor) current[vendedorKey] = payload.vendedor;
        if (payload.gerencia) current[gerenciaKey] = payload.gerencia;
        if (payload.foco) current[focoKey] = payload.foco;
        if (payload.atuacao) current[atuacaoKey] = payload.atuacao;
        if (payload.aplicacao) current[aplicacaoKey] = payload.aplicacao;
        if (payload.equipamentos) current[equipamentosKey] = payload.equipamentos;
        if (payload.data) current[dataKey] = formatDateFromInput(payload.data);
        if (payload.ativo) current[ativoKey] = payload.ativo;
    }

    current[atualizKey] = formatDate(new Date());
    current[syncKey] = Date.now();

    await updateRow('Funil', rowIndex + 2, headers.map((h) => (current[h] !== undefined ? current[h] : '')));
    clearCacheByPrefix(['f_', 'd_', 'funil_sheet_raw']);
    const clienteKeyForLog = Object.keys(current).find((k) => k.toLowerCase() === 'cliente') || 'Cliente';
    // Avisa também qual era o status antes — sem isso, "editou uma
    // oportunidade" não dizia nada sobre o que de fato mudou, e quem recebe
    // o aviso (admin/gerente) não tinha como saber o status anterior na
    // hora que alguém move pra CONCLUIDO/PERDIDO, por exemplo.
    let detalhesLog = current[clienteKeyForLog];
    if (payload.status !== undefined && String(statusAnterior || '').trim() !== String(payload.status || '').trim()) {
        detalhesLog += ` — Status: ${statusAnterior || '-'} → ${payload.status || '-'}`;
    }
    await logAudit(user, 'editou', 'funil', id, detalhesLog);
    return { status: 'success', funil: normalizeFunilRow(current) };
}

// Marca "não é duplicado de verdade" — mesmo motivo/uso do
// handleMarkPropostaNaoDuplicado (lib/handlers/proposals.js): a detecção
// de ⚠️ Duplicado (cliente+foco+aplicação iguais) é só uma heurística no
// front, sem distinguir repetição por engano de negociação legítima.
export async function handleMarkFunilNaoDuplicado(payload) {
    const user = await verifyUser(payload.user);
    const id = String(payload.id || '').trim();
    await ensureFunilAtualizacaoColumn();
    const headers = await getHeaders('Funil');
    const rows = await getSheetObjects('Funil');
    const rowIndex = rows.findIndex((r) => String(r.Id || r.ID || '') === id);
    if (rowIndex === -1) throw new Error('Registro não encontrado.');
    const current = rows[rowIndex];
    const vendedorKeyForOwnership = Object.keys(current).find((k) => k.toLowerCase() === 'vendedor') || 'Vendedor';
    const gerenciaKeyForOwnership = Object.keys(current).find((k) => k.toLowerCase() === 'gerencia') || 'Gerencia';
    if (!userOwnsRow({ Vendedor: current[vendedorKeyForOwnership], Gerencia: current[gerenciaKeyForOwnership] }, user, 'funil')) {
        throw new Error('Você não tem permissão para editar este registro.');
    }
    const naoDupKey = findKey(headers, ['NaoDuplicado', 'NAODUPLICADO']) || 'NaoDuplicado';
    const syncKey = findKey(headers, ['SyncTimestamp', 'SYNCTIMESTAMP']) || 'SyncTimestamp';
    current[naoDupKey] = payload.naoDuplicado ? 'Sim' : '';
    current[syncKey] = Date.now();
    await updateRow('Funil', rowIndex + 2, headers.map((h) => (current[h] !== undefined ? current[h] : '')));
    clearCacheByPrefix(['f_', 'd_', 'funil_sheet_raw']);
    return { status: 'success', funil: normalizeFunilRow(current) };
}

export async function handleDeleteFunil(payload) {
    const user = await ensureCanDelete(payload.user);
    const id = String(payload.id || '').trim();

    const rows = await getSheetObjects('Funil');
    const rowIndex = rows.findIndex((r) => String(r.Id || r.ID || '') === id);
    if (rowIndex === -1) throw new Error('Registro nao encontrado para exclusao.');
    const toDelete = rows[rowIndex];
    const vendedorKeyDel = Object.keys(toDelete).find((k) => k.toLowerCase() === 'vendedor') || 'Vendedor';
    const gerenciaKeyDel = Object.keys(toDelete).find((k) => k.toLowerCase() === 'gerencia') || 'Gerencia';
    if (!userOwnsRow({ Vendedor: toDelete[vendedorKeyDel], Gerencia: toDelete[gerenciaKeyDel] }, user, 'funil')) {
        throw new Error('Você não tem permissão para apagar este registro.');
    }
    const clienteKeyForDelete = Object.keys(toDelete).find((k) => k.toLowerCase() === 'cliente') || 'Cliente';
    const cliente = toDelete[clienteKeyForDelete] || '';

    await deleteRow('Funil', rowIndex + 2);
    clearCacheByPrefix(['f_', 'd_', 'funil_sheet_raw']);
    await logAudit(user, 'apagou', 'funil', id, cliente);
    return { status: 'success', message: 'Registro apagado.' };
}

// Apaga vários de uma vez (limpar duplicados de reimportação, principalmente).
// Lê a aba uma vez, resolve todas as linhas e manda um único batchUpdate —
// apagar um por um em paralelo embaralharia os índices (cada delete desloca
// as linhas de baixo), e em série gastaria 3 chamadas por registro.
export async function handleDeleteFunilBatch(payload) {
    const user = await ensureCanDelete(payload.user);
    const ids = new Set((payload.ids || []).map((x) => String(x || '').trim()).filter(Boolean));
    if (!ids.size) throw new Error('Nenhum registro selecionado.');
    if (ids.size > 200) throw new Error('Selecione no máximo 200 registros por vez.');

    const rows = await getSheetObjects('Funil');
    const targets = [];
    rows.forEach((r, i) => {
        const id = String(r.Id || r.ID || '');
        if (!ids.has(id)) return;
        const vendedorKeyB = Object.keys(r).find((k) => k.toLowerCase() === 'vendedor') || 'Vendedor';
        const gerenciaKeyB = Object.keys(r).find((k) => k.toLowerCase() === 'gerencia') || 'Gerencia';
        if (!userOwnsRow({ Vendedor: r[vendedorKeyB], Gerencia: r[gerenciaKeyB] }, user, 'funil')) return;
        const clienteKey = Object.keys(r).find((k) => k.toLowerCase() === 'cliente') || 'Cliente';
        targets.push({ id, rowNumber: i + 2, cliente: r[clienteKey] || '' });
    });
    if (!targets.length) throw new Error('Nenhum dos registros foi encontrado (já apagados?).');

    await deleteRows('Funil', targets.map((t) => t.rowNumber));
    clearCacheByPrefix(['f_', 'd_', 'funil_sheet_raw']);
    for (const t of targets) await logAudit(user, 'apagou', 'funil', t.id, t.cliente);
    return { status: 'success', deleted: targets.map((t) => t.id), message: `${targets.length} registro(s) apagado(s).` };
}

export async function handleDebugFunilHeaders(payload) {
    await ensureAdmin(payload.user);
    const headers = await getHeaders('Funil');
    const rows = await getSheetObjects('Funil');
    const firstRaw = rows[0] || {};
    const firstNorm = rows.length > 0 ? normalizeFunilRow(rows[0]) : {};
    const lkDebug = {};
    Object.keys(firstRaw).forEach((k) => { lkDebug[k.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim()] = k; });
    return { status: 'success', headers, firstRow: firstRaw, firstRowNormalized: firstNorm, lkIndex: lkDebug, rowCount: rows.length };
}
