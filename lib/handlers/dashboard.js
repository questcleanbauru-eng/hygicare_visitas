import { batchGetSheetObjects, getSheetObjects, withCache, lerAbasCompartilhadas } from '../sheets.js';
import { verifyUser, filterByUser, parseDate, isDateWithinLastDays, daysSinceDate, isConfigOn, resolvePermission, canUsarRelatorioEspecial, canFotosVisita, canVariasVisitas } from '../common.js';
import { normalizeVisitRow } from './visits.js';
import { normalizeProposalRow } from './proposals.js';
import { readFunilRows } from './funil.js';
import { readAgendamentoRows } from './agendamentos.js';
import { readEmailConfig } from './config.js';
import { readRadarClienteRows, RADAR_CLIENTES_CACHE_TTL } from './radar.js';
import { readClientesPrincipaisCompliance } from './manutencao.js';
import { readContratoRows } from './contratos.js';
import { readCampanhaRows } from './campanhas.js';
import { nowInSaoPaulo } from './resumo.js';

export async function handleGetDashboardData(payload) {
    const user = await verifyUser(payload.user);
    return withCache('d_' + user.email, 120, async () => {
        // Visitas + Propostas numa unica chamada batchGet em vez de 2 separadas
        // (buscada só se algum dos dois caches abaixo estiver frio).
        // Lê Visitas + Propostas (+ Funil, se a aba existir) numa chamada só e
        // deixa no mesmo cache que as listas usam (ver lerAbasCompartilhadas).
        const getVpRaw = () => withCache('vp_raw', 60, async () => {
            try { return await lerAbasCompartilhadas(['Visitas', 'Propostas', 'Funil']); }
            catch (e) { return lerAbasCompartilhadas(['Visitas', 'Propostas']); } // sem aba Funil
        });
        const visits = await withCache('v_' + user.email, 180, async () =>
            await filterByUser((await getVpRaw()).Visitas.map(normalizeVisitRow), user, 'visits'));
        const proposals = await withCache('p_' + user.email, 180, async () =>
            await filterByUser((await getVpRaw()).Propostas.map(normalizeProposalRow), user, 'proposals'));

        let funil = [];
        try {
            await getVpRaw().catch(() => null); // Funil já vem junto, se ainda não estava no cache
            funil = await withCache('f_' + user.email, 180, () => readFunilRows(user));
        } catch (e) { /* aba Funil pode não existir ainda */ }

        let proximosAgendamentos = [];
        // Início novo: "Vencidas" (retornos pendentes com data já passada) e
        // "Próximos retornos" (pendentes de hoje em diante) contados sobre
        // TODOS os agendamentos pendentes do usuário — proximosAgendamentos
        // acima é só os 5 primeiros, então contar em cima dele subestimava.
        // Mesmo escopo de permissão de readAgendamentoRows (admin vê equipe,
        // vendedor só os dele). Só devolve números + os 5 próximos futuros.
        let retornosVencidos = 0, retornosProximosTotal = 0, retornosFuturos = [];
        try {
            const agendamentos = await withCache('ag_' + user.email, 120, () => readAgendamentoRows(user));
            const pendentes = agendamentos
                .filter((a) => String(a.status || '').toLowerCase() === 'pendente')
                .map((a) => ({ ...a, _data: parseDate(a.dataAgendada) }))
                .filter((a) => a._data)
                .sort((a, b) => a._data.getTime() - b._data.getTime());
            const toItem = (a) => ({ id: a.id, cliente: a.cliente, cidade: a.cidade, dataAgendada: a.dataAgendada });
            proximosAgendamentos = pendentes.slice(0, 5).map(toItem);
            const hojeAg = nowInSaoPaulo(); hojeAg.setHours(0, 0, 0, 0);
            const futuros = pendentes.filter((a) => a._data.getTime() >= hojeAg.getTime());
            retornosVencidos = pendentes.length - futuros.length;
            retornosProximosTotal = futuros.length;
            retornosFuturos = futuros.slice(0, 5).map(toItem);
        } catch (e) { /* aba Agendamentos pode não existir ainda */ }

        let contratosTotal = 0, contratosVencidos = 0, contratosVenceEmBreve = 0;
        try {
            const contratos = await withCache('ct_' + user.email, 180, () => readContratoRows(user));
            const hoje = nowInSaoPaulo(); hoje.setHours(0, 0, 0, 0);
            contratos.forEach((c) => {
                // Encerrado (Ativo=Não) ou pausado não entra na contagem de
                // vencidos/vence-em-breve — mesmo critério do cron de
                // pendências por WhatsApp, pra não cobrar um contrato que o
                // admin já marcou como resolvido/em análise.
                if (String(c.ativo || '').trim().toLowerCase() === 'nao') return;
                contratosTotal++;
                if (String(c.pausado || '').trim().toLowerCase() === 'sim') return;
                const d = parseDate(c.fim);
                if (!d) return;
                const dias = Math.round((d.getTime() - hoje.getTime()) / 86400000);
                if (dias < 0) contratosVencidos++;
                else if (dias <= 30) contratosVenceEmBreve++;
            });
        } catch (e) { /* aba Contratos pode não existir ainda */ }

        // Campanhas de atualização: só quem cria (admin/gerente) tem
        // motivo pra ver esse painel na Home.
        let campanhasTotal = 0, campanhasRespondidas = 0, campanhasPendentes = 0;
        const profileForCampanhas = String(user.profile || '').trim().toLowerCase();
        if (profileForCampanhas === 'admin' || profileForCampanhas === 'gerente') {
            try {
                const campanhas = await withCache('campanhas_dash_' + user.email, 60, () => readCampanhaRows(user));
                campanhasTotal = campanhas.length;
                campanhasRespondidas = campanhas.filter((c) => c.status === 'concluida').length;
                campanhasPendentes = campanhasTotal - campanhasRespondidas;
            } catch (e) { /* aba Campanhas pode não existir ainda */ }
        }

        const appConfig = await withCache('app_config', 600, () => readEmailConfig());

        const weeklyVisits = visits.filter((v) => isDateWithinLastDays(v['Data da Visita'], 7)).length;
        const openProposals = proposals.filter((p) => String(p.Status || '').toUpperCase() === 'AGUARDANDO').length;
        const overdueProposals = proposals.filter((p) =>
            String(p.Status || '').toUpperCase() === 'AGUARDANDO' && daysSinceDate(p['Atualização']) > 30).length;
        const funilAtivo = funil.filter((f) =>
            String(f.ativo || '').toLowerCase() === 'sim' && !['CONCLUIDO', 'PERDIDO'].includes(String(f.status || '').toUpperCase())).length;
        const overdueFunil = funil.filter((f) =>
            String(f.ativo || '').toLowerCase() === 'sim' &&
            !['CONCLUIDO', 'PERDIDO'].includes(String(f.status || '').toUpperCase()) &&
            daysSinceDate(f.atualizacao || f.data) > 30).length;
        // Mesma regra do overdueFunil (ativo + não fechado + 30+ dias sem
        // atualização) — antes pegava qualquer oportunidade ativa, inclusive
        // já Concluída/Perdida, mostrando "830d sem atualização" num negócio
        // que já foi resolvido e não precisa de mais nada.
        const recentFunil = funil
            .filter((f) =>
                String(f.ativo || '').toLowerCase() === 'sim' &&
                !['CONCLUIDO', 'PERDIDO'].includes(String(f.status || '').toUpperCase()) &&
                daysSinceDate(f.atualizacao || f.data) > 30)
            .sort((a, b) => daysSinceDate(b.atualizacao || b.data) - daysSinceDate(a.atualizacao || a.data))
            .slice(0, 5);
        const funilDiversey = funil.filter((f) =>
            f.funilDiversey === 'Sim' &&
            String(f.ativo || '').toLowerCase() === 'sim' &&
            !['CONCLUIDO', 'PERDIDO'].includes(String(f.status || '').toUpperCase())).length;

        const profile = String(user.profile || '').trim().toLowerCase();

        // KPIs de "meus clientes" (Radar) na Home — carteira fechada +
        // quantos está prospectando agora, só computa se o vendedor tem
        // acesso ao Radar (evita ler a aba à toa pra quem nunca usa).
        const canAccessRadar = isConfigOn(appConfig.radar_desativado)
            ? false
            : resolvePermission(profile, user.permAcessoRadar, isConfigOn(appConfig.permitir_acesso_radar));
        let radarClientesCarteira = 0;
        let radarClientesProspeccao = 0;
        if (canAccessRadar) {
            try {
                const radarAll = await withCache('radar_clientes_all', RADAR_CLIENTES_CACHE_TTL, () => readRadarClienteRows());
                const email = String(user.email || '').trim().toLowerCase();
                const hoje = nowInSaoPaulo(); hoje.setHours(0, 0, 0, 0);
                radarClientesCarteira = radarAll.filter((c) =>
                    c.status === 'ja_atendido' && String(c.indicadoPorEmail || '').trim().toLowerCase() === email).length;
                radarClientesProspeccao = radarAll.filter((c) => {
                    if (String(c.reservadoPorEmail || '').trim().toLowerCase() !== email) return false;
                    const ate = parseDate(c.reservadoAte);
                    return !!ate && ate >= hoje;
                }).length;
            } catch (e) { /* aba RadarClientes pode não existir ainda */ }
        }

        // Clientes Principais (ver manutencao.js) pendentes de relatório este
        // mês, já escopados pro usuário logado (vendedor só os dele, gerente
        // só a gerência, admin tudo) — try/catch porque a aba pode não
        // existir ainda (ninguém cadastrou nenhum cliente principal).
        let clientesPrincipaisPendentes = [];
        try {
            const cp = await withCache('cp_' + user.email, 180, () => readClientesPrincipaisCompliance(user));
            clientesPrincipaisPendentes = cp.filter((c) => !c.emDia).map((c) => ({ id: c.id, cliente: c.cliente }));
        } catch (e) { /* aba ClientesPrincipais pode não existir ainda */ }

        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const visitsByDay = [];
        for (let i = 6; i >= 0; i--) {
            const d = new Date(today.getTime() - i * 86400000);
            visitsByDay.push({ date: d.toISOString().substring(0, 10), count: 0 });
        }
        visits.forEach((v) => {
            const d = parseDate(v['Data da Visita']);
            if (!d) return;
            d.setHours(0, 0, 0, 0);
            const label = d.toISOString().substring(0, 10);
            const entry = visitsByDay.find((x) => x.date === label);
            if (entry) entry.count++;
        });

        let teamData = null;
        if (profile !== 'vendedor') {
            const sevenDaysAgo = new Date();
            sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
            sevenDaysAgo.setHours(0, 0, 0, 0);
            const byVendedor = {};
            visits.forEach((v) => {
                const d = parseDate(v['Data da Visita']);
                if (!d || d < sevenDaysAgo) return;
                const vendor = String(v['Vendedor/Gerente'] || '').trim();
                if (!vendor) return;
                byVendedor[vendor] = (byVendedor[vendor] || 0) + 1;
            });
            teamData = Object.keys(byVendedor).sort().map((v) => ({ vendedor: v, visitas: byVendedor[v] }));
        }

        // Ranking mensal (Meta/Realizado/Projeção) — distinto do teamData acima
        // (que é o gráfico de barras dos últimos 7 dias): aqui a base é o mês
        // corrente inteiro, comparado contra a meta cadastrada por vendedor
        // (coluna MetaVisitasMes em Vendedores, editável pelo Admin), e inclui
        // todo mundo da gerência mesmo quem ainda não bateu nenhuma visita no
        // mês — é justamente quem mais precisa aparecer no ranking.
        let teamRanking = null;
        if (profile !== 'vendedor') {
            const vendedoresRaw = await withCache('vendedores_raw', 300, () => getSheetObjects('Vendedores'));
            const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
            const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
            const dayOfMonth = today.getDate();

            const byVendedorMonth = {};
            visits.forEach((v) => {
                const d = parseDate(v['Data da Visita']);
                if (!d || d < monthStart) return;
                const vendor = String(v['Vendedor/Gerente'] || '').trim();
                if (vendor) byVendedorMonth[vendor] = (byVendedorMonth[vendor] || 0) + 1;
            });

            const userGer = String(user.gerencia || '').trim().toLowerCase();
            teamRanking = vendedoresRaw
                .filter((v) => String(v.Perfil || '').trim().toLowerCase() !== 'admin')
                .filter((v) => profile === 'admin' || String(v.Gerencia || '').trim().toLowerCase() === userGer)
                .map((v) => {
                    const vendedor = String(v.NomeVendedor || '').trim();
                    const realizado = byVendedorMonth[vendedor] || 0;
                    const meta = Number(v.MetaVisitasMes) || 0;
                    const projecao = dayOfMonth > 0 ? Math.round((realizado / dayOfMonth) * daysInMonth) : 0;
                    return { vendedor, meta, realizado, projecao, percentual: meta > 0 ? Math.round((realizado / meta) * 100) : null };
                })
                .filter((r) => r.vendedor)
                .sort((a, b) => (b.percentual ?? -1) - (a.percentual ?? -1) || b.realizado - a.realizado);
        }

        const ago = new Date();
        ago.setDate(ago.getDate() - 7);
        ago.setHours(0, 0, 0, 0);
        const recentVisits = visits.filter((v) => { const d = parseDate(v['Data da Visita']); return d && d >= ago; })
            .sort((a, b) => {
                const da = parseDate(a['Data da Visita']);
                const db = parseDate(b['Data da Visita']);
                return (db ? db.getTime() : 0) - (da ? da.getTime() : 0);
            })
            .slice(0, 5)
            .map((v) => ({
                ID: v.ID, 'Vendedor/Gerente': v['Vendedor/Gerente'], 'Data da Visita': v['Data da Visita'],
                'Tipo da Visita': v['Tipo da Visita'], Cliente: v.Cliente, Cidade: v.Cidade
            }));

        const recentProposals = proposals
            .filter((p) => String(p.Status || '').toUpperCase() === 'AGUARDANDO' && daysSinceDate(p['Atualização']) > 30)
            .sort((a, b) => daysSinceDate(b['Atualização']) - daysSinceDate(a['Atualização']))
            .slice(0, 5)
            .map((p) => ({
                ID: p.ID, Cliente: p.Cliente, Status: p.Status, Produto: p.Produto,
                'Atualização': p['Atualização'], Cidade: p.Cidade, Vendedor: p.Vendedor,
                Gerencia: p.Gerencia || p['Gerência'] || ''
            }));

        return {
            status: 'success',
            data: {
                weeklyVisits, teamWeeklyVisits: weeklyVisits, openProposals, overdueProposals,
                funilAtivo, overdueFunil, funilDiversey,
                contratosTotal, contratosVencidos, contratosVenceEmBreve,
                campanhasTotal, campanhasRespondidas, campanhasPendentes,
                metaVisitas: parseInt(appConfig.meta_visitas_semana || '0', 10),
                visitsByDay, teamData, teamRanking, recentVisits, recentProposals,
                recentFunil: recentFunil.map((f) => ({
                    id: f.id, cliente: f.cliente, status: f.status, ativo: f.ativo, atualizacao: f.atualizacao, data: f.data
                })),
                proximosAgendamentos, retornosVencidos, retornosProximosTotal, retornosFuturos,
                loadDias: parseInt(appConfig.load_dias || '30', 10),
                canDelete: resolvePermission(profile, user.permDelete, isConfigOn(appConfig.permitir_apagar_outros)),
                canCreateProposalFunil: resolvePermission(profile, user.permCriarPropostaFunil, isConfigOn(appConfig.permitir_criar_proposta_funil)),
                // Sem toggle global (diferente das outras 3 acima) — igual
                // permVerTodasVisitas: cada vendedor/gerente só ganha se o
                // admin liberar individualmente (Admin > Usuários).
                canLancarDespesas: profile === 'admin' || String(user.permDespesas || '').trim().toLowerCase() === 'sim',
                canRelatorioEspecial: canUsarRelatorioEspecial(user),
                canFotosVisita: canFotosVisita(user),
                canVariasVisitas: canVariasVisitas(user),
                // Só reflete o toggle do admin — a exigência de visita recente
                // (ensureCanAccessRadar, backend) é decidida na hora de abrir a
                // tela, não aqui: o item de nav sempre aparece pra quem tem o
                // toggle liberado, e a própria tela do Radar explica o motivo
                // caso o acesso seja negado (em vez de só sumir do menu sem
                // explicação).
                canAccessRadar,
                telasBloqueadas: user.telasBloqueadas || [],
                radarClientesCarteira,
                radarClientesProspeccao,
                clientesPrincipaisPendentes
            }
        };
    });
}

// ── Pendências agrupadas por vendedor/gerente (tela de Notificações) ────
// Reaproveita os mesmos critérios de "atrasado" já usados acima (30 dias
// sem atualização) e os mesmos leitores escopados por usuário (admin vê
// todo mundo; gerente só a própria gerência) — só que aqui agrupados por
// pessoa em vez de somados num total só, pra dar pro admin/gerente cutucar
// exatamente quem está devendo o quê.
export async function handleGetPendenciasPorVendedor(payload) {
    const user = await verifyUser(payload.user);
    const profile = String(user.profile || '').trim().toLowerCase();
    if (profile !== 'admin' && profile !== 'gerente') throw new Error('Só admin ou gerente pode ver isso.');
    const userGer = String(user.gerencia || '').trim().toLowerCase();

    // Cálculo pesado (lê Vendedores + Visitas/Propostas + Funil + Campanhas +
    // ClientesPrincipais/Clientes/Manutenção) — sem cache no resultado
    // inteiro, cada visita à tela (e cada "Tentar novamente" de quem
    // esbarrasse numa cota) refazia tudo de novo, o que já bastou pra
    // estourar a cota de leitura da planilha. O resultado é o mesmo pra
    // qualquer admin (ou qualquer gerente da mesma gerência), então cachear
    // por escopo em vez de por e-mail individual multiplica bem menos o
    // acerto de cache entre usuários diferentes olhando a mesma coisa.
    const cacheKey = 'pv_' + (profile === 'gerente' ? 'ger_' + userGer : 'admin');
    return withCache(cacheKey, 120, async () => {
        const [vendedorRows, propostas, funil, campanhas, clientesPrincipais] = await Promise.all([
            withCache('vendedores_all', 60, () => getSheetObjects('Vendedores')),
            withCache('vp_raw', 60, () => batchGetSheetObjects(['Visitas', 'Propostas']))
                .then((r) => filterByUser(r.Propostas.map(normalizeProposalRow), user, 'proposals')), // filterByUser agora é async — .then() já encadeia certo sem precisar de async aqui
            readFunilRows(user),
            readCampanhaRows(user),
            readClientesPrincipaisCompliance(user).catch(() => [])
        ]);

        const porNome = new Map();
        vendedorRows.forEach((v) => {
            const perfilV = String(v.Perfil || '').trim().toLowerCase();
            if (perfilV === 'admin') return;
            if (profile === 'gerente' && String(v.Gerencia || '').trim().toLowerCase() !== userGer) return;
            const nome = String(v.NomeVendedor || '').trim();
            if (!nome) return;
            porNome.set(nome.toLowerCase(), {
                nome, gerencia: v.Gerencia || '', perfil: v.Perfil || '',
                overdueProposals: 0, overdueFunil: 0, campanhasPendentes: [], clientesPrincipaisPendentes: []
            });
        });

        propostas.forEach((p) => {
            if (String(p.Status || '').toUpperCase() !== 'AGUARDANDO') return;
            if (daysSinceDate(p['Atualização']) <= 30) return;
            const acc = porNome.get(String(p.Vendedor || '').trim().toLowerCase());
            if (acc) acc.overdueProposals++;
        });

        funil.forEach((f) => {
            if (String(f.ativo || '').toLowerCase() !== 'sim') return;
            if (['CONCLUIDO', 'PERDIDO'].includes(String(f.status || '').toUpperCase())) return;
            if (daysSinceDate(f.atualizacao || f.data) <= 30) return;
            const acc = porNome.get(String(f.vendedor || '').trim().toLowerCase());
            if (acc) acc.overdueFunil++;
        });

        campanhas.forEach((c) => {
            if (c.status === 'concluida') return;
            const acc = porNome.get(String(c.vendedorDestino || '').trim().toLowerCase());
            if (acc) acc.campanhasPendentes.push({ id: c.id, titulo: c.titulo, tipo: c.tipo });
        });

        clientesPrincipais.forEach((c) => {
            if (c.emDia) return;
            String(c.vendedores || '').split(/[;,|]/).map((s) => s.trim()).filter(Boolean).forEach((nomeV) => {
                const acc = porNome.get(nomeV.toLowerCase());
                if (acc) acc.clientesPrincipaisPendentes.push(c.cliente);
            });
        });

        const vendedores = Array.from(porNome.values())
            .map((v) => ({ ...v, total: v.overdueProposals + v.overdueFunil + v.campanhasPendentes.length + v.clientesPrincipaisPendentes.length }))
            .sort((a, b) => b.total - a.total || a.nome.localeCompare(b.nome, 'pt-BR'));

        return { status: 'success', vendedores };
    });
}
