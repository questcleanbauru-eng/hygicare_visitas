import {
    getSheetObjects, getSheetWithHeaders, getHeaders, appendRow, updateRow, deleteRow, deleteRows,
    sheetExists, createSheet, withCache, clearCacheByPrefix
} from '../sheets.js';
import { verifyUser, formatDate, formatDateFromInput, resolveCreateId } from '../common.js';
import { logAudit } from '../audit.js';
import { handleUpdateProposal, normalizeProposalRow } from './proposals.js';
import { handleUpdateFunil, normalizeFunilRow } from './funil.js';
import { handleCreateVisit } from './visits.js';
import { sendPushToVendedor } from './push.js';
import { createAgendamentoInterno, readAgendamentoRows, closeAgendamentosByCampanha, updateAgendamentosDataByCampanha } from './agendamentos.js';
import { sendEmail } from '../email.js';
import { resolveAdminsAtivos } from './lembreteClientes.js';

// Campanha de atualização: o admin/gerente monta uma lista de Propostas OU
// de Funil, gera um link e manda pro vendedor. O vendedor abre (login normal
// do app), vê cada cliente com o status/comentário atual e um campo pra
// descrever a situação — cada "salvar" grava direto na Proposta/Funil de
// verdade (reaproveitando handleUpdateProposal/handleUpdateFunil, que já
// validam o dono) e marca o item como respondido.

const SHEET = 'Campanhas';
const HEADERS = [
    'Id', 'Titulo', 'Tipo', 'CriadaPor', 'CriadaPorEmail', 'CriadaEm', 'VendedorDestino', 'PrazoAte', 'Status', 'Itens',
    'PrimeiroAcessoEm', 'UltimoAcessoEm', 'EncerradaManualmente'
];

async function ensureSheet() {
    if (!(await sheetExists(SHEET))) {
        await createSheet(SHEET);
        await appendRow(SHEET, HEADERS);
        return;
    }
    await withCache('campanhas_headers_ensured', 600, async () => {
        const headers = await getHeaders(SHEET);
        const missing = HEADERS.filter((h) => !headers.includes(h));
        if (missing.length) await updateRow(SHEET, 1, [...headers, ...missing]);
        return true;
    });
}

function parseItens(value) {
    try { const v = JSON.parse(value || '[]'); return Array.isArray(v) ? v : []; }
    catch (e) { return []; }
}

// Texto do log/notificação de um item respondido. O Id do item é interno
// ("g13" no grupo da campanha combinada, "d1765..._0" nos relatórios, o Id
// da linha em Proposta/Funil) e chegava cru na notificação, sem dizer de
// qual cliente era. Item de Proposta/Funil não guarda o cliente — ali vai
// o título da campanha (a notificação "editou uma proposta" do próprio
// update já diz o cliente).
function descreverItemCampanha(campanha, it) {
    const cliente = String((it && it.cliente) || '').trim();
    const titulo = String(campanha.titulo || '').trim();
    if (cliente && titulo) return `${cliente} — ${titulo}`;
    return cliente || titulo || String((it && it.id) || '');
}

function rowToCampanha(row) {
    const itens = parseItens(row.Itens);
    return {
        id: String(row.Id || ''),
        titulo: row.Titulo || '',
        tipo: (row.Tipo || 'proposta'),
        criadaPor: row.CriadaPor || '',
        criadaEm: row.CriadaEm || '',
        vendedorDestino: row.VendedorDestino || '',
        prazoAte: row.PrazoAte || '',
        status: row.Status || 'aberta',
        itens,
        total: itens.length,
        respondidos: itens.filter((i) => i.respondidoEm).length,
        primeiroAcessoEm: row.PrimeiroAcessoEm || '',
        ultimoAcessoEm: row.UltimoAcessoEm || '',
        // Diferencia "encerrada na mão pelo admin/gerente" (ainda pode
        // faltar cliente pra atualizar) de "concluída de verdade" (todos
        // os itens respondidos) — os dois usam status:'concluida' (mesmo
        // efeito de bloquear o link pro vendedor), só a etiqueta exibida
        // no Admin muda.
        encerradaManualmente: String(row.EncerradaManualmente || '').trim().toLowerCase() === 'sim'
    };
}

function isAdminOrGerente(user) {
    const p = String(user.profile || '').trim().toLowerCase();
    return p === 'admin' || p === 'gerente';
}

// "Dono" de uma campanha = quem criou (CriadaPorEmail) — usado nas ações
// por Id (ver/responder/editar data de resposta/encerrar/mudar prazo) pra
// um gerente só mexer nas campanhas que ELE criou, não nas de outro
// gerente/equipe. readCampanhaRows já aplica esse mesmo recorte na
// listagem (handleGetCampanhas); isAdminOrGerente sozinho (sem checar a
// linha) deixava qualquer gerente abrir/editar/encerrar campanha alheia
// sabendo o Id.
function isAdminOuCriador(user, row) {
    if (String(user.profile || '').trim().toLowerCase() === 'admin') return true;
    return String(row.CriadaPorEmail || '').trim().toLowerCase() === String(user.email || '').trim().toLowerCase();
}

const TIPO_LABEL = {
    combinada: 'atualizar Funil e Propostas',
    proposta: 'atualizar', funil: 'atualizar', visita: 'completar um relatório de visita',
    manutencao: 'completar um relatório de aferição', relatoriotecnico: 'completar um relatório SPSP'
};

const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Junta cliente + status final de cada item — sem cache (roda uma vez só,
// no instante em que a campanha inteira acaba de ser concluída, então quer
// o dado que acabou de ser gravado, não uma cópia de até 60s atrás).
async function buildCampanhaResumoItens(campanha) {
    if (campanha.tipo === 'visita' || campanha.tipo === 'manutencao' || campanha.tipo === 'relatoriotecnico') {
        return campanha.itens.map((it) => ({ cliente: it.cliente || '(sem nome)', status: '', comentario: it.relatorio || '' }));
    }
    if (campanha.tipo === 'combinada') {
        const [funis, propostas] = await Promise.all([getSheetObjects('Funil'), getSheetObjects('Propostas')]);
        const byF = new Map(funis.map((r) => [String(r.Id || r.ID || ''), r]));
        const byP = new Map(propostas.map((r) => [String(r.Id || r.ID || ''), r]));
        return campanha.itens.map((it) => {
            const details = (it.targets || []).map((t) => {
                const raw = t.tipo === 'funil' ? byF.get(String(t.id)) : byP.get(String(t.id));
                if (!raw) return null;
                if (t.tipo === 'funil') { const f = normalizeFunilRow(raw); return `Funil: ${f.status || '-'} — ${f.comentarios || ''}`; }
                const p = normalizeProposalRow(raw); return `Proposta: ${p.Status || '-'} — ${p['Atualizar/OBS'] || ''}`;
            }).filter(Boolean);
            return { cliente: it.cliente || '(sem nome)', status: '', comentario: details.join('\n') };
        });
    }
    const dataRows = campanha.tipo === 'funil' ? await getSheetObjects('Funil') : await getSheetObjects('Propostas');
    const byId = new Map(dataRows.map((r) => [String(r.Id || r.ID || ''), r]));
    return campanha.itens.map((it) => {
        const raw = byId.get(String(it.id));
        if (!raw) return { cliente: '(registro removido)', status: '', comentario: '' };
        if (campanha.tipo === 'funil') {
            const f = normalizeFunilRow(raw);
            return { cliente: f.cliente, status: f.status, comentario: f.comentarios || '' };
        }
        const p = normalizeProposalRow(raw);
        return { cliente: p.Cliente, status: p.Status, comentario: p['Atualizar/OBS'] || '' };
    });
}

function buildCampanhaConcluidaEmailHtml(campanha, itens, vendedorNome) {
    const linhas = itens.map((it) => `
        <tr><td style="padding:10px 0;border-bottom:1px solid #e2e8f0">
            <p style="margin:0;font-size:14px;font-weight:700;color:#0f172a">${esc(it.cliente || '-')}${it.status ? ` <span style="font-weight:400;color:#1d4ed8">— ${esc(it.status)}</span>` : ''}</p>
            ${it.comentario ? `<p style="margin:4px 0 0;font-size:13px;color:#64748b">${esc(it.comentario)}</p>` : ''}
        </td></tr>`).join('');
    const appUrl = process.env.APP_URL || 'https://hygicare-visitas.vercel.app';
    return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 0;font-family:Arial,Helvetica,sans-serif">
        <tr><td align="center">
            <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:10px;overflow:hidden;max-width:560px">
                <tr><td style="background:#1e3a8a;padding:20px 24px">
                    <p style="margin:0;font-size:12px;font-weight:700;letter-spacing:0.08em;color:#c7d2fe;text-transform:uppercase">Hygicare</p>
                    <p style="margin:2px 0 0;font-size:19px;font-weight:700;color:#ffffff">${esc(vendedorNome)} concluiu "${esc(campanha.titulo)}"</p>
                </td></tr>
                <tr><td style="padding:18px 24px 4px">
                    <p style="margin:0 0 8px;font-size:13px;font-weight:700;letter-spacing:0.04em;color:#64748b;text-transform:uppercase">${itens.length} cliente${itens.length > 1 ? 's' : ''} atualizado${itens.length > 1 ? 's' : ''}</p>
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${linhas}</table>
                </td></tr>
                <tr><td style="padding:20px 24px 24px">
                    <a href="${esc(appUrl)}" style="display:inline-block;background:#0f172a;color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;padding:10px 20px;border-radius:999px">Abrir o app →</a>
                </td></tr>
            </table>
        </td></tr>
    </table>`;
}

// ── Criar ───────────────────────────────────────────────────────────────
export async function handleCriarCampanha(payload) {
    const user = await verifyUser(payload.user);
    if (!isAdminOrGerente(user)) throw new Error('Só admin ou gerente pode criar campanhas.');

    const tipo = String(payload.tipo || '').trim().toLowerCase();
    if (!['proposta', 'funil', 'combinada', 'visita', 'manutencao', 'relatoriotecnico'].includes(tipo)) throw new Error('Tipo inválido.');

    // "visita"/"manutencao"/"relatoriotecnico" não referenciam registro
    // existente (o vendedor é quem vai criar o registro de verdade ao
    // responder) — o item carrega os dados do rascunho (cliente, cidade...)
    // direto no Itens, em vez de só um Id.
    let itens;
    if (tipo === 'combinada') {
        const refs = Array.isArray(payload.itemRefs) ? payload.itemRefs : [];
        const [funis, propostas] = await Promise.all([getSheetObjects('Funil'), getSheetObjects('Propostas')]);
        const funilById = new Map(funis.map((r) => [String(r.Id || r.ID || ''), normalizeFunilRow(r)]));
        const propostaById = new Map(propostas.map((r) => [String(r.Id || r.ID || ''), normalizeProposalRow(r)]));
        const key = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
        const groups = new Map();
        for (const ref of refs) {
            const tipoRef = String(ref.tipo || '').toLowerCase(); const itemId = String(ref.id || '').trim();
            if (!itemId || !['funil', 'proposta'].includes(tipoRef)) continue;
            const row = tipoRef === 'funil' ? funilById.get(itemId) : propostaById.get(itemId);
            if (!row) continue;
            const cliente = tipoRef === 'funil' ? row.cliente : row.Cliente;
            const foco = tipoRef === 'funil' ? row.foco : row.Foco;
            if (!key(cliente)) continue;
            const outroTipo = tipoRef === 'funil' ? 'proposta' : 'funil';
            const vinculadoId = String((tipoRef === 'funil' ? row.propostaVinculada : row.funilVinculado) || '').trim();
            let groupKey = vinculadoId
                ? [...groups.entries()].find(([, g]) => g.targets.some((t) => t.tipo === outroTipo && t.id === vinculadoId))?.[0]
                : '';
            groupKey = groupKey || `${key(cliente)}|${key(foco)}`;
            if (!groups.has(groupKey)) groups.set(groupKey, { id: `g${groups.size + 1}`, cliente, cidade: tipoRef === 'funil' ? row.cidade : row.Cidade, foco, targets: [] });
            const group = groups.get(groupKey);
            if (!group.targets.some((t) => t.tipo === tipoRef && t.id === itemId)) group.targets.push({
                tipo: tipoRef, id: itemId, cliente,
                cidade: tipoRef === 'funil' ? row.cidade : row.Cidade, foco
            });
        }
        itens = [...groups.values()].map((g) => ({ ...g, respondidoEm: '', respondidoPor: '' }));
        if (!itens.length) throw new Error('Selecione ao menos um item vÃ¡lido.');
    } else if (tipo === 'visita') {
        const drafts = Array.isArray(payload.itensVisita) ? payload.itensVisita : [];
        if (!drafts.length) throw new Error('Preencha ao menos um relatório.');
        itens = drafts.map((d, i) => ({
            id: 'd' + Date.now() + '_' + i,
            cliente: String(d.cliente || '').trim(),
            cidade: String(d.cidade || '').trim(),
            areaAtuacao: String(d.areaAtuacao || '').trim(),
            tipoVisita: String(d.tipoVisita || '').trim(),
            data: String(d.data || '').trim(),
            relatorio: String(d.relatorio || '').trim(),
            respondidoEm: '', respondidoPor: '', visitaId: ''
        }));
        if (itens.some((d) => !d.cliente)) throw new Error('Informe o cliente em cada relatório.');
    } else if (tipo === 'manutencao') {
        const drafts = Array.isArray(payload.itensManutencao) ? payload.itensManutencao : [];
        if (!drafts.length) throw new Error('Preencha ao menos um relatório.');
        itens = drafts.map((d, i) => ({
            id: 'd' + Date.now() + '_' + i,
            cliente: String(d.cliente || '').trim(),
            cidade: String(d.cidade || '').trim(),
            relatorio: String(d.relatorio || '').trim(),
            // 'geral' ou '' (Aferição) — mesma variante de manutencao.js,
            // pra abrir o formulário certo quando o vendedor for preencher
            // (ver RELATORIO_PREENCHER_CONFIG/wireCard, campanhas.js).
            tipoRelatorio: String(d.tipoRelatorio || '').trim(),
            respondidoEm: '', respondidoPor: ''
        }));
        if (itens.some((d) => !d.cliente)) throw new Error('Informe o cliente em cada relatório.');
    } else if (tipo === 'relatoriotecnico') {
        const drafts = Array.isArray(payload.itensRelatorioTecnico) ? payload.itensRelatorioTecnico : [];
        if (!drafts.length) throw new Error('Preencha ao menos um relatório.');
        itens = drafts.map((d, i) => ({
            id: 'd' + Date.now() + '_' + i,
            cliente: String(d.cliente || '').trim(),
            cidade: String(d.cidade || '').trim(),
            relatorio: String(d.relatorio || '').trim(),
            // 'paulo' ou '' (SPSP padrão) — mesma variante de
            // relatorioTecnico.js (ver RELATORIO_PREENCHER_CONFIG/wireCard).
            tipoRelatorio: String(d.tipoRelatorio || '').trim(),
            respondidoEm: '', respondidoPor: ''
        }));
        if (itens.some((d) => !d.cliente)) throw new Error('Informe o cliente em cada relatório.');
    } else {
        const ids = Array.from(new Set((payload.itemIds || []).map((x) => String(x || '').trim()).filter(Boolean)));
        if (!ids.length) throw new Error('Selecione ao menos um cliente.');
        itens = ids.map((itemId) => ({ id: itemId, respondidoEm: '', respondidoPor: '' }));
    }
    const vendedor = String(payload.vendedorDestino || '').trim();
    if (!vendedor) throw new Error('Escolha o vendedor que vai preencher.');

    await ensureSheet();
    const headers = await getHeaders(SHEET);
    const id = String(resolveCreateId(payload));
    const now = new Date();
    const fields = {
        Id: id,
        Titulo: String(payload.titulo || '').trim() || `${tipo === 'visita' ? 'Relatório de visita' : 'Atualização'} ${formatDate(now)}`,
        Tipo: tipo,
        CriadaPor: user.name,
        CriadaPorEmail: user.email,
        CriadaEm: formatDate(now),
        VendedorDestino: vendedor,
        PrazoAte: payload.prazoAte ? String(payload.prazoAte) : '',
        Status: 'aberta',
        Itens: JSON.stringify(itens)
    };
    await appendRow(SHEET, headers.map((h) => (fields[h] !== undefined ? fields[h] : '')));
    clearCacheByPrefix(['campanhas_']);
    await logAudit(user, 'criou', 'campanha', id, fields.Titulo);

    await sendPushToVendedor(vendedor, {
        title: '🔔 ' + user.name.split(' ')[0] + ' pediu uma atualização',
        body: `${itens.length} cliente${itens.length > 1 ? 's' : ''} pra você ${TIPO_LABEL[tipo] || 'atualizar'}.`,
        page: 'campanha-preencher', params: { id }, tag: 'campanha-' + id
    });

    // Prazo definido → gera um agendamento pro vendedor de destino, pra
    // aparecer na Agenda dele e entrar automaticamente no lembrete de "1
    // semana antes" (ver lembretesAgendamento.js). Best-effort: campanha
    // já foi criada e não pode falhar por causa disso.
    if (fields.PrazoAte) {
        await createAgendamentoInterno({
            vendedor,
            cliente: fields.Titulo,
            dataAgendadaFormatada: fields.PrazoAte,
            observacao: `Prazo da campanha — ${itens.length} cliente${itens.length > 1 ? 's' : ''} pra ${TIPO_LABEL[tipo] || 'atualizar'}.`,
            campanhaOrigemId: id
        });
    }

    return { status: 'success', campanha: rowToCampanha(fields), id };
}

// ── Ler uma campanha (pro vendedor preencher) ───────────────────────────
export async function handleGetCampanha(payload) {
    const user = await verifyUser(payload.user);
    const id = String(payload.id || '').trim();
    await ensureSheet();
    const headers = await getHeaders(SHEET);
    // Mesma chave de cache que readCampanhaRows usa (bem abaixo) — a
    // campanha de atualização é aberta 2x por visita (ver campanhas.js no
    // frontend), então sem isso cada abertura já custava 2 leituras cheias
    // da aba só pra achar 1 linha.
    const rows = await withCache('campanhas_all', 60, () => getSheetObjects(SHEET));
    const rowIndex = rows.findIndex((r) => String(r.Id || '') === id);
    if (rowIndex === -1) throw new Error('Campanha não encontrada.');
    const row = rows[rowIndex];
    const campanha = rowToCampanha(row);

    const nome = String(user.name || '').trim().toLowerCase();
    const isDono = nome === String(campanha.vendedorDestino || '').trim().toLowerCase();
    const podeVer = isAdminOuCriador(user, row) || isDono;
    if (!podeVer) throw new Error('Esta campanha foi enviada para outro vendedor.');
    // Encerrada (manualmente pelo admin/gerente, ou automaticamente quando
    // todos os itens já foram respondidos) — o vendedor não acessa mais o
    // link; admin/gerente (criador) ainda pode abrir pra conferir.
    if (campanha.status === 'concluida' && !isAdminOuCriador(user, row)) {
        throw new Error('Esta campanha foi encerrada.');
    }

    // Registra o acesso — só quando é o vendedor de verdade (o
    // vendedorDestino) abrindo, não quando outro admin/gerente entra só pra
    // conferir. isDono já garante isso (bate o nome de quem abriu com o
    // destinatário) mesmo se esse vendedor também for admin/gerente — antes
    // isso ficava travado por engano quando a campanha era endereçada a um
    // admin/gerente, e o "acessou em" nunca era gravado pra esses casos.
    // "Ver como o vendedor vê" (payload.visualizar) nunca conta como acesso.
    if (isDono && !payload.visualizar) {
        const now = formatDate(new Date()) + ' ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
        const primeiroKey = Object.keys(row).find((k) => k.toLowerCase() === 'primeiroacessoem') || 'PrimeiroAcessoEm';
        const ultimoKey = Object.keys(row).find((k) => k.toLowerCase() === 'ultimoacessoem') || 'UltimoAcessoEm';
        row[ultimoKey] = now;
        if (!row[primeiroKey]) row[primeiroKey] = now;
        try {
            await updateRow(SHEET, rowIndex + 2, headers.map((h) => (row[h] !== undefined ? row[h] : '')));
            clearCacheByPrefix(['campanhas_']);
        } catch (e) { /* não bloqueia o vendedor por causa disso */ }
        campanha.primeiroAcessoEm = row[primeiroKey];
        campanha.ultimoAcessoEm = row[ultimoKey];
    }

    // "visita"/"manutencao"/"relatoriotecnico" não referenciam registro
    // existente — o rascunho já carrega os dados de exibição direto no item
    // (ver handleCriarCampanha).
    if (campanha.tipo === 'visita' || campanha.tipo === 'manutencao' || campanha.tipo === 'relatoriotecnico') {
        const itensDraft = campanha.itens.map((it) => ({ ...it, tipo: campanha.tipo }));
        return { status: 'success', campanha: { ...campanha, itens: undefined }, itens: itensDraft };
    }

    // Junta os dados atuais de cada item. Cache compartilhado com
    // proposals.js (mesma chave/formato) pro caso de Propostas; Funil não
    // tinha uma chave "getSheetObjects puro" existente pra reaproveitar
    // (funil_sheet_raw usa getSheetWithHeaders, formato diferente), então
    // ganhou uma própria.
    if (campanha.tipo === 'combinada') {
        const [funis, propostas] = await Promise.all([
            withCache('funil_sheet_objects_raw', 60, () => getSheetObjects('Funil')),
            withCache('propostas_sheet_raw', 60, () => getSheetObjects('Propostas'))
        ]);
        const mapF = new Map(funis.map((x) => [String(x.Id || x.ID || ''), x]));
        const mapP = new Map(propostas.map((x) => [String(x.Id || x.ID || ''), x]));
        const itens = campanha.itens.map((it) => {
            const targets = (it.targets || []).map((t) => {
                const raw = t.tipo === 'funil' ? mapF.get(String(t.id)) : mapP.get(String(t.id));
                if (!raw) return { ...t, ausente: true };
                if (t.tipo === 'funil') { const f = normalizeFunilRow(raw); return { ...t, cliente: f.cliente, status: f.status, comentarios: f.comentarios, motivoPerda: f.motivoPerda, funilDiversey: f.funilDiversey === 'Sim' }; }
                const p = normalizeProposalRow(raw); return { ...t, cliente: p.Cliente, status: p.Status, comentarios: p['Atualizar/OBS'], resumo: p.Resumo || '' };
            });
            return { ...it, targets, ausente: !targets.some((t) => !t.ausente), tipos: targets.map((t) => t.tipo), comentarios: targets.map((t) => t.comentarios).filter(Boolean).join('\n') };
        });
        return { status: 'success', campanha: { ...campanha, itens: undefined }, itens };
    }
    const dataRows = campanha.tipo === 'funil'
        ? await withCache('funil_sheet_objects_raw', 60, () => getSheetObjects('Funil'))
        : await withCache('propostas_sheet_raw', 60, () => getSheetObjects('Propostas'));
    const byId = new Map(dataRows.map((r) => [String(r.Id || r.ID || ''), r]));

    const itens = campanha.itens.map((it) => {
        const raw = byId.get(String(it.id));
        if (!raw) return { id: it.id, respondidoEm: it.respondidoEm, respondidoPor: it.respondidoPor, ausente: true };
        if (campanha.tipo === 'funil') {
            const f = normalizeFunilRow(raw);
            return {
                id: it.id, tipo: 'funil', respondidoEm: it.respondidoEm, respondidoPor: it.respondidoPor,
                cliente: f.cliente, cidade: f.cidade, foco: f.foco, atuacao: f.atuacao, aplicacao: f.aplicacao,
                valor: f.vlMensal, vendedor: f.vendedor, status: f.status, atualizacao: f.atualizacao || f.data,
                comentarios: f.comentarios, motivoPerda: f.motivoPerda, funilDiversey: f.funilDiversey === 'Sim'
            };
        }
        const p = normalizeProposalRow(raw);
        return {
            id: it.id, tipo: 'proposta', respondidoEm: it.respondidoEm, respondidoPor: it.respondidoPor,
            cliente: p.Cliente, cidade: p.Cidade, foco: p.Foco, produtos: p.Produtos,
            vendedor: p.Vendedor, status: p.Status, atualizacao: p['Atualização'],
            comentarios: p['Atualizar/OBS'],
            resumo: p.Resumo || ''
        };
    });

    return { status: 'success', campanha: { ...campanha, itens: undefined }, itens };
}

// Campanha combinada (Funil + Propostas do mesmo cliente): a caixa de
// Comentário abre vazia, porque cada registro tem o seu histórico, então
// chega aqui só a nota nova ("DD/MM/AAAA - ..."). Gravar essa nota direto
// SUBSTITUÍA o histórico inteiro (Comentarios do Funil / Atualizar/OBS da
// Proposta). Agora ela entra no topo e o histórico de cada registro segue
// embaixo — mesmo formato das campanhas só de Funil ou só de Propostas
// (withDatedNoteHeader). Leitura fresca (sem cache), só quando há nota.
async function historicosAtuais(targets, nota) {
    const mapa = new Map();
    if (!String(nota || '').trim()) return mapa;
    const precisa = (tipo) => targets.some((t) => t.tipo === tipo);
    const [funis, propostas] = await Promise.all([
        precisa('funil') ? getSheetObjects('Funil') : [],
        precisa('proposta') ? getSheetObjects('Propostas') : []
    ]);
    const porId = (rows) => new Map(rows.map((r) => [String(r.Id || r.ID || ''), r]));
    const mapF = porId(funis), mapP = porId(propostas);
    for (const t of targets) {
        const raw = t.tipo === 'funil' ? mapF.get(String(t.id)) : mapP.get(String(t.id));
        if (!raw) continue;
        mapa.set(`${t.tipo}:${t.id}`, t.tipo === 'funil' ? normalizeFunilRow(raw).comentarios : normalizeProposalRow(raw)['Atualizar/OBS']);
    }
    return mapa;
}

// Nota nova no topo + histórico embaixo. Sem nota → '' (os handlers de
// Funil/Proposta não mexem no campo). Mesma nota já no topo (resposta
// reenviada pela fila offline, ou salva 2x) → não repete.
export function notaNoTopo(nota, historico) {
    const n = String(nota || '').trim();
    const h = String(historico || '').trim();
    if (!n) return '';
    if (!h) return n;
    if (h === n || h.startsWith(n + '\n')) return h;
    return `${n}\n${h}`;
}

// ── Responder um item ──────────────────────────────────────────────────
export async function handleResponderCampanhaItem(payload) {
    const user = await verifyUser(payload.user);
    const id = String(payload.campanhaId || '').trim();
    const itemId = String(payload.itemId || '').trim();

    await ensureSheet();
    const headers = await getHeaders(SHEET);
    const rows = await getSheetObjects(SHEET);
    const rowIndex = rows.findIndex((r) => String(r.Id || '') === id);
    if (rowIndex === -1) throw new Error('Campanha não encontrada.');
    const current = rows[rowIndex];
    const campanha = rowToCampanha(current);

    const nome = String(user.name || '').trim().toLowerCase();
    const podeResponder = isAdminOuCriador(user, current) || nome === String(campanha.vendedorDestino || '').trim().toLowerCase();
    if (!podeResponder) throw new Error('Esta campanha foi enviada para outro vendedor.');
    if (campanha.status === 'concluida' && !isAdminOuCriador(user, current)) {
        throw new Error('Esta campanha foi encerrada.');
    }

    const itens = campanha.itens;
    const it = itens.find((x) => String(x.id) === itemId);
    if (!it) throw new Error('Item não faz parte desta campanha.');

    // "visita" não tem registro pra atualizar — o vendedor está CRIANDO a
    // Visita agora, com os dados do rascunho como ponto de partida (todos
    // editáveis: payload manda o valor final de cada campo).
    if (campanha.tipo === 'visita') {
        const createRes = await handleCreateVisit({
            dataVisita: payload.dataVisita || it.data,
            horario: payload.horario,
            cliente: payload.cliente || it.cliente,
            cidade: payload.cidade || it.cidade,
            areaAtuacao: payload.areaAtuacao || it.areaAtuacao,
            tipoVisita: payload.tipoVisita || it.tipoVisita,
            potencialCliente: payload.potencialCliente || '',
            contato: payload.contato || '',
            veiculo: payload.veiculo || '',
            observacao: payload.comentario,
            user: payload.user
        });
        const createdVisit = createRes && (createRes.visit || (createRes.visits && createRes.visits[0]));
        it.visitaId = createdVisit ? String(createdVisit.ID || createdVisit.id || '') : '';
    } else if (campanha.tipo === 'manutencao') {
        // "manutencao" também não tem registro pra atualizar — mas o
        // formulário de Manutenção é complexo demais (itens, fotos,
        // assinaturas) pra recriar aqui. O vendedor é levado pro formulário
        // real já preenchido (ver manutencao.js) e SÓ DEPOIS de salvar por lá
        // esta chamada acontece, só pra confirmar a resposta e guardar o Id
        // criado por referência.
        it.manutencaoId = payload.manutencaoId || '';
    } else if (campanha.tipo === 'relatoriotecnico') {
        // Mesmo caso de "manutencao" acima: formulário complexo demais (várias
        // seções de checklist) pra recriar aqui — só confirma a resposta
        // depois que o vendedor salvou de verdade em relatorioTecnico.js.
        it.relatorioTecnicoId = payload.relatorioTecnicoId || '';
    } else if (campanha.tipo === 'combinada') {
        const targets = it.targets || [];
        const historicos = await historicosAtuais(targets, payload.comentario);
        for (const target of targets) {
            const comentario = notaNoTopo(payload.comentario, historicos.get(`${target.tipo}:${target.id}`));
            if (target.tipo === 'funil') await handleUpdateFunil({ id: target.id, status: payload.statuses?.funil, comentarios: comentario, motivoPerda: payload.motivoPerda, user: payload.user });
            else if (target.tipo === 'proposta') await handleUpdateProposal({ id: target.id, status: payload.statuses?.proposta, obs: comentario, user: payload.user });
        }
    } else if (campanha.tipo === 'funil') {
        // Grava na Proposta/Funil real — reaproveita o handler existente, que
        // já valida se o vendedor é dono da linha.
        await handleUpdateFunil({
            id: itemId, status: payload.status, comentarios: payload.comentario,
            motivoPerda: payload.motivoPerda, user: payload.user
        });
    } else {
        await handleUpdateProposal({
            id: itemId, status: payload.status, obs: payload.comentario, user: payload.user
        });
    }

    // Relê a linha bem na hora de escrever, em vez de reusar a leitura do
    // início da função — entre aquela leitura e aqui pode ter passado tempo
    // de verdade (handleCreateVisit/handleUpdateFunil/handleUpdateProposal
    // acima fazem I/O própria), e se a MESMA campanha tiver outro item
    // sendo respondido em paralelo nesse meio-tempo (ex.: usuário clicando
    // "Salvar" em dois cards seguidos sem esperar o primeiro terminar),
    // escrever em cima da leitura antiga apagava a resposta que o outro
    // item já tinha acabado de gravar — a campanha "via" só um dos dois
    // itens como respondido pra sempre, mesmo as duas pessoas tendo
    // preenchido tudo. Isso não elimina a corrida por completo (a API do
    // Sheets não tem escrita condicional/com versão aqui), mas encolhe a
    // janela pro tempo só entre esta releitura e a escrita logo abaixo.
    const freshRows = await getSheetObjects(SHEET);
    const freshRowIndex = freshRows.findIndex((r) => String(r.Id || '') === id);
    if (freshRowIndex === -1) throw new Error('Campanha não encontrada.');
    const freshCurrent = freshRows[freshRowIndex];
    const freshItens = rowToCampanha(freshCurrent).itens;
    const freshIt = freshItens.find((x) => String(x.id) === itemId) || it;
    freshIt.respondidoEm = formatDate(new Date());
    freshIt.respondidoPor = user.name;
    if (it.visitaId !== undefined) freshIt.visitaId = it.visitaId;
    if (it.manutencaoId !== undefined) freshIt.manutencaoId = it.manutencaoId;
    if (it.relatorioTecnicoId !== undefined) freshIt.relatorioTecnicoId = it.relatorioTecnicoId;
    const todosOk = freshItens.every((x) => x.respondidoEm);
    const itensKey = Object.keys(freshCurrent).find((k) => k.toLowerCase() === 'itens') || 'Itens';
    const statusKey = Object.keys(freshCurrent).find((k) => k.toLowerCase() === 'status') || 'Status';
    freshCurrent[itensKey] = JSON.stringify(freshItens);
    if (todosOk) freshCurrent[statusKey] = 'concluida';

    await updateRow(SHEET, freshRowIndex + 2, headers.map((h) => (freshCurrent[h] !== undefined ? freshCurrent[h] : '')));
    clearCacheByPrefix(['campanhas_']);
    await logAudit(user, 'respondeu', 'campanha', id, descreverItemCampanha(campanha, freshIt));

    // Fecha o(s) agendamento(s)-lembrete dessa campanha assim que ela é
    // concluída de verdade (todo item respondido) — sem isso, quem
    // respondeu TUDO antes do prazo continuava sendo cobrado pelo robô de
    // WhatsApp (o agendamento interno ficava "Pendente" pra sempre, só
    // fechava em handleEncerrarCampanha, o encerramento manual pelo admin).
    if (todosOk) await closeAgendamentosByCampanha(id, 'Concluido');

    // Avisa por e-mail quem criou a campanha E todo admin ativo assim que
    // ela é concluída de verdade (todo item respondido) — não a cada item,
    // senão viraria spam numa campanha com vários clientes. Admin entra
    // sempre (pedido explícito: visibilidade mesmo quando quem criou foi um
    // gerente), deduplicado contra quem criou pra não mandar 2x pra mesma
    // pessoa. Best-effort: um problema no e-mail não pode fazer a resposta
    // do vendedor "falhar" pra ele.
    if (todosOk) {
        try {
            const admins = await resolveAdminsAtivos();
            const destinatarios = new Set();
            if (current.CriadaPorEmail) destinatarios.add(String(current.CriadaPorEmail).trim().toLowerCase());
            admins.forEach((a) => { if (a.EmailLogin) destinatarios.add(String(a.EmailLogin).trim().toLowerCase()); });
            if (destinatarios.size) {
                const resumoItens = await buildCampanhaResumoItens(campanha);
                const html = buildCampanhaConcluidaEmailHtml(campanha, resumoItens, user.name);
                await sendEmail({ to: Array.from(destinatarios).join(','), subject: `✅ ${user.name} concluiu "${campanha.titulo}"`, html });
            }
        } catch (e) { /* nunca derruba o fluxo principal */ }
    }

    return { status: 'success', respondidos: itens.filter((x) => x.respondidoEm).length, total: itens.length, concluida: todosOk };
}

// Corrige a data de resposta de um item já respondido — pedido do admin pra
// quando o vendedor atualizou em campo num dia e só sincronizou/salvou
// depois (respondidoEm fica com a data do salvamento, não da visita real).
// Só admin/gerente, e só em item que já tem resposta (não é um jeito de
// marcar como respondido sem responder).
export async function handleUpdateCampanhaItemRespondidoEm(payload) {
    const user = await verifyUser(payload.user);
    if (!isAdminOrGerente(user)) throw new Error('Só admin ou gerente pode editar a data de resposta.');
    const id = String(payload.campanhaId || '').trim();
    const itemId = String(payload.itemId || '').trim();
    const novaData = formatDateFromInput(payload.data);
    if (!novaData) throw new Error('Informe a nova data.');

    await ensureSheet();
    const headers = await getHeaders(SHEET);
    const rows = await getSheetObjects(SHEET);
    const rowIndex = rows.findIndex((r) => String(r.Id || '') === id);
    if (rowIndex === -1) throw new Error('Campanha não encontrada.');
    const current = rows[rowIndex];
    if (!isAdminOuCriador(user, current)) throw new Error('Você não pode editar esta campanha.');
    const campanha = rowToCampanha(current);

    const it = campanha.itens.find((x) => String(x.id) === itemId);
    if (!it) throw new Error('Item não faz parte desta campanha.');
    if (!it.respondidoEm) throw new Error('Este cliente ainda não foi respondido.');
    it.respondidoEm = novaData;

    const itensKey = Object.keys(current).find((k) => k.toLowerCase() === 'itens') || 'Itens';
    current[itensKey] = JSON.stringify(campanha.itens);
    await updateRow(SHEET, rowIndex + 2, headers.map((h) => (current[h] !== undefined ? current[h] : '')));
    clearCacheByPrefix(['campanhas_']);
    await logAudit(user, 'editou data de resposta', 'campanha', id, descreverItemCampanha(campanha, it));

    return { status: 'success', respondidoEm: novaData };
}

// Lê as campanhas já escopadas (gerente só as que ele criou, admin todas)
// — reaproveitado pelo handler de listagem e pelo painel do Dashboard.
export async function readCampanhaRows(user) {
    await ensureSheet();
    let rows = await withCache('campanhas_all', 60, () => getSheetObjects(SHEET));
    if (String(user.profile || '').trim().toLowerCase() === 'gerente') {
        const e = String(user.email || '').trim().toLowerCase();
        rows = rows.filter((r) => String(r.CriadaPorEmail || '').trim().toLowerCase() === e);
    }
    return rows.map(rowToCampanha).sort((a, b) => Number(b.id) - Number(a.id));
}

// Usado por Manutencao/RelatorioTecnico antes de apagar um registro: um
// item de campanha de manutencao/relatoriotecnico só ganha manutencaoId/
// relatorioTecnicoId quando o vendedor responde (ver handleResponderCampanhaItem
// acima) — nesse momento o item já vira "respondido", mas a campanha inteira
// pode continuar aberta (outros itens ainda pendentes). Apagar o registro
// sem avisar deixaria esse item apontando pra um Id que não existe mais.
export async function findCampanhaAbertaVinculada(user, tipo, linkField, id) {
    const campanhas = await readCampanhaRows(user);
    return campanhas.find((c) => c.tipo === tipo && c.status !== 'concluida'
        && c.itens.some((it) => String(it[linkField] || '') === String(id))) || null;
}

// ── Lista pro admin acompanhar ─────────────────────────────────────────
export async function handleGetCampanhas(payload) {
    const user = await verifyUser(payload.user);
    if (!isAdminOrGerente(user)) throw new Error('Acesso restrito.');
    const campanhas = await readCampanhaRows(user);
    return { status: 'success', campanhas };
}

// Encerra a campanha na mão (independente de quantos itens já foram
// respondidos) — o vendedor perde acesso ao link (ver handleGetCampanha/
// handleResponderCampanhaItem) e o agendamento gerado pelo prazo (se
// houver) sai da Agenda junto.
//
// Também toca (bump de Atualização/Atualizacao, sem mexer em status/
// comentário) a Proposta/Funil de cada item AINDA NÃO respondido — pedido
// explícito: encerrar manualmente deve "contar" pra tela de pendências
// (getPendenciasPorVendedor, dashboard.js) igual uma resposta de verdade
// contaria, senão o item continua aparecendo como atrasado pra sempre
// mesmo a campanha já estando encerrada. Item que o vendedor JÁ respondeu
// nem precisa disso — handleResponderCampanhaItem já tocou na hora.
export async function handleEncerrarCampanha(payload) {
    const user = await verifyUser(payload.user);
    if (!isAdminOrGerente(user)) throw new Error('Só admin ou gerente pode encerrar campanhas.');
    const id = String(payload.id || '').trim();

    await ensureSheet();
    const headers = await getHeaders(SHEET);
    const rows = await getSheetObjects(SHEET);
    const rowIndex = rows.findIndex((r) => String(r.Id || '') === id);
    if (rowIndex === -1) throw new Error('Campanha não encontrada.');
    const current = rows[rowIndex];
    if (!isAdminOuCriador(user, current)) throw new Error('Você não pode encerrar esta campanha.');
    const statusKey = Object.keys(current).find((k) => k.toLowerCase() === 'status') || 'Status';
    const tituloKey = Object.keys(current).find((k) => k.toLowerCase() === 'titulo') || 'Titulo';
    const encerradaKey = Object.keys(current).find((k) => k.toLowerCase() === 'encerradamanualmente') || 'EncerradaManualmente';
    const tipo = current.Tipo || 'proposta';
    const itens = parseItens(current.Itens);
    current[statusKey] = 'concluida';
    current[encerradaKey] = 'Sim';

    await updateRow(SHEET, rowIndex + 2, headers.map((h) => (current[h] !== undefined ? current[h] : '')));
    clearCacheByPrefix(['campanhas_']);
    await logAudit(user, 'encerrou', 'campanha', id, current[tituloKey] || '');
    await closeAgendamentosByCampanha(id, 'Concluido');

    if (!['visita', 'manutencao', 'relatoriotecnico'].includes(tipo)) {
        for (const it of itens) {
            if (it.respondidoEm) continue; // já tocado de verdade quando o vendedor respondeu
            try {
                if (tipo === 'funil') await handleUpdateFunil({ id: it.id, user: payload.user });
                else await handleUpdateProposal({ id: it.id, user: payload.user });
            } catch (e) { /* item já apagado, ou fora do escopo do gerente — ignora e segue */ }
        }
        clearCacheByPrefix(['pv_']); // tela de Notificações recalcula na hora
    }

    return { status: 'success', message: 'Campanha encerrada.' };
}

// Encerrar uma campanha no Admin (acima) NÃO edita a Proposta/Funil em si —
// só para de cobrar o vendedor. Quando o admin fecha em massa sem cada item
// ter sido respondido de verdade, a Proposta/Funil continua com a
// "Atualização" antiga e aparece como pendente/atrasada na tela de
// Notificações (getPendenciasPorVendedor, dashboard.js), que olha pra essa
// data direto na planilha, não pro status da campanha. Esta ação toca
// (handleUpdateFunil/handleUpdateProposal com payload mínimo — os dois já
// bumpam Atualização/Atualizacao incondicionalmente, sem mexer em mais
// nada) cada item das campanhas selecionadas, pra refletir que o admin
// considerou isso resolvido. "visita"/"manutencao"/"relatoriotecnico" não
// têm registro de Proposta/Funil pra tocar, então ficam de fora.
export async function handleTocarItensCampanhaBatch(payload) {
    const user = await verifyUser(payload.user);
    if (!isAdminOrGerente(user)) throw new Error('Só admin ou gerente pode fazer isso.');
    const ids = Array.from(new Set((payload.ids || []).map((x) => String(x || '').trim()).filter(Boolean)));
    if (!ids.length) throw new Error('Nenhuma campanha selecionada.');

    const campanhas = await readCampanhaRows(user);
    let tocados = 0;
    let ignorados = 0;
    for (const id of ids) {
        const campanha = campanhas.find((c) => String(c.id) === id);
        if (!campanha) continue;
        if (['visita', 'manutencao', 'relatoriotecnico'].includes(campanha.tipo)) {
            ignorados += (campanha.itens || []).length;
            continue;
        }
        for (const it of campanha.itens || []) {
            try {
                if (campanha.tipo === 'funil') await handleUpdateFunil({ id: it.id, user: payload.user });
                else await handleUpdateProposal({ id: it.id, user: payload.user });
                tocados++;
            } catch (e) { ignorados++; } // item já apagado, ou fora do escopo do gerente — segue pros outros
        }
    }
    clearCacheByPrefix(['pv_']); // tela de Notificações (getPendenciasPorVendedor) recalcula na hora, não só daqui 2min
    return { status: 'success', tocados, ignorados };
}

// Prorroga (ou antecipa) o prazo de uma campanha já criada, sem precisar
// apagar e gerar outra — pedido do admin pra campanha vencida que só
// precisa de mais tempo, não de recomeçar do zero. Move junto a data do
// agendamento gerado pelo prazo original (se houver), senão a Agenda
// continuaria mostrando o compromisso na data antiga/vencida.
export async function handleUpdateCampanhaPrazo(payload) {
    const user = await verifyUser(payload.user);
    if (!isAdminOrGerente(user)) throw new Error('Só admin ou gerente pode alterar o prazo.');
    const id = String(payload.id || '').trim();
    const novoPrazo = formatDateFromInput(payload.prazoAte);
    if (!novoPrazo) throw new Error('Informe o novo prazo.');

    await ensureSheet();
    const headers = await getHeaders(SHEET);
    const rows = await getSheetObjects(SHEET);
    const rowIndex = rows.findIndex((r) => String(r.Id || '') === id);
    if (rowIndex === -1) throw new Error('Campanha não encontrada.');
    const current = rows[rowIndex];
    if (!isAdminOuCriador(user, current)) throw new Error('Você não pode alterar o prazo desta campanha.');
    const campanha = rowToCampanha(current);
    if (campanha.status === 'concluida') throw new Error('Essa campanha já foi encerrada/concluída.');

    const prazoKey = Object.keys(current).find((k) => k.toLowerCase() === 'prazoate') || 'PrazoAte';
    current[prazoKey] = novoPrazo;

    await updateRow(SHEET, rowIndex + 2, headers.map((h) => (current[h] !== undefined ? current[h] : '')));
    clearCacheByPrefix(['campanhas_']);
    await logAudit(user, 'alterou prazo', 'campanha', id, novoPrazo);
    await updateAgendamentosDataByCampanha(id, novoPrazo);

    return { status: 'success', prazoAte: novoPrazo };
}

// Backfill — cobre campanhas com prazo criadas ANTES do agendamento
// automático existir (ver commit que adicionou createAgendamentoInterno
// em handleCriarCampanha). Idempotente: pula qualquer campanha que já
// tenha um agendamento com esse CampanhaOrigemId, então rodar de novo não
// duplica nada.
export async function handleBackfillAgendamentosCampanha(payload) {
    const user = await verifyUser(payload.user);
    if (String(user.profile || '').trim().toLowerCase() !== 'admin') {
        throw new Error('Só administradores podem rodar esse backfill.');
    }
    const SYSTEM_USER = { profile: 'admin', name: '', email: '', gerencia: '' };
    const [campanhas, agendamentos] = await Promise.all([
        readCampanhaRows(SYSTEM_USER),
        readAgendamentoRows(SYSTEM_USER)
    ]);
    const jaCobertas = new Set(agendamentos.map((a) => a.campanhaOrigemId).filter(Boolean));

    const elegiveis = campanhas.filter((c) => c.status !== 'concluida' && c.prazoAte && !jaCobertas.has(c.id));

    let criadas = 0;
    for (const c of elegiveis) {
        const r = await createAgendamentoInterno({
            vendedor: c.vendedorDestino,
            cliente: c.titulo,
            dataAgendadaFormatada: c.prazoAte,
            observacao: `Prazo da campanha — ${c.total} cliente${c.total > 1 ? 's' : ''} pra ${TIPO_LABEL[c.tipo] || 'atualizar'}.`,
            campanhaOrigemId: c.id
        });
        if (r) criadas++;
    }

    return {
        status: 'success',
        encontradas: campanhas.filter((c) => c.status !== 'concluida' && c.prazoAte).length,
        jaExistiam: jaCobertas.size,
        criadas,
        message: `${criadas} agendamento(s) criado(s) a partir de campanhas já abertas com prazo.`
    };
}

// Limpeza pontual: campanhas já marcadas "concluida" (todo item respondido)
// de ANTES de handleResponderCampanhaItem passar a fechar o agendamento-
// lembrete sozinho continuavam com esse agendamento "Pendente" pra sempre —
// o robô de WhatsApp seguia cobrando quem já tinha respondido tudo. Roda
// uma vez pra fechar os que já ficaram pra trás (pode rodar de novo sem
// duplicar nem reabrir nada — closeAgendamentosByCampanha só mexe em quem
// ainda está Pendente).
export async function handleCloseAgendamentosCampanhasConcluidas(payload) {
    const user = await verifyUser(payload.user);
    if (String(user.profile || '').trim().toLowerCase() !== 'admin') {
        throw new Error('Só administradores podem rodar essa limpeza.');
    }
    const SYSTEM_USER = { profile: 'admin', name: '', email: '', gerencia: '' };
    const campanhas = await readCampanhaRows(SYSTEM_USER);
    const concluidas = campanhas.filter((c) => c.status === 'concluida');
    for (const c of concluidas) {
        await closeAgendamentosByCampanha(c.id, 'Concluido');
    }
    return {
        status: 'success',
        verificadas: concluidas.length,
        message: `${concluidas.length} campanha(s) concluída(s) verificada(s) — lembretes pendentes fechados.`
    };
}

export async function handleDeleteCampanha(payload) {
    const user = await verifyUser(payload.user);
    if (String(user.profile || '').trim().toLowerCase() !== 'admin') throw new Error('Só admin pode apagar campanhas.');
    const id = String(payload.id || '').trim();
    await ensureSheet();
    const rows = await getSheetObjects(SHEET);
    const rowIndex = rows.findIndex((r) => String(r.Id || '') === id);
    if (rowIndex === -1) throw new Error('Campanha não encontrada.');
    await deleteRow(SHEET, rowIndex + 2);
    clearCacheByPrefix(['campanhas_']);
    await logAudit(user, 'apagou', 'campanha', id, rows[rowIndex].Titulo || '');
    return { status: 'success', message: 'Campanha apagada.' };
}

// Apaga várias de uma vez. Lê a aba uma vez, resolve todas as linhas e manda
// um único batchUpdate — apagar uma por uma em paralelo embaralharia os
// índices (cada delete desloca as linhas de baixo), e em série gastaria 3
// chamadas por registro.
export async function handleDeleteCampanhaBatch(payload) {
    const user = await verifyUser(payload.user);
    if (String(user.profile || '').trim().toLowerCase() !== 'admin') throw new Error('Só admin pode apagar campanhas.');
    const ids = new Set((payload.ids || []).map((x) => String(x || '').trim()).filter(Boolean));
    if (!ids.size) throw new Error('Nenhuma campanha selecionada.');
    if (ids.size > 200) throw new Error('Selecione no máximo 200 campanhas por vez.');

    await ensureSheet();
    const rows = await getSheetObjects(SHEET);
    const targets = [];
    rows.forEach((r, i) => {
        const id = String(r.Id || '');
        if (!ids.has(id)) return;
        targets.push({ id, rowNumber: i + 2, titulo: r.Titulo || '' });
    });
    if (!targets.length) throw new Error('Nenhuma das campanhas foi encontrada (já apagadas?).');

    await deleteRows(SHEET, targets.map((t) => t.rowNumber));
    clearCacheByPrefix(['campanhas_']);
    for (const t of targets) await logAudit(user, 'apagou', 'campanha', t.id, t.titulo);
    return { status: 'success', deleted: targets.map((t) => t.id), message: `${targets.length} campanha(s) apagada(s).` };
}
