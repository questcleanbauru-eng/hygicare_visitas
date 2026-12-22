import { contarAtencao, desenharAtencao } from '../utils/inicioExtras.js';
import { state, navigateTo, navegacaoAtiva } from '../app.js';
import { callAPI, ensureFormData, getDashboardData, saveCache } from '../api.js';
import { escapeHtml, isAdminOrGerenteUser, getInitials, fieldIconSvg, parseDisplayDate } from '../utils/format.js';
import { showToast, setSaving, skeletonList, addScrollTop, initializeSearchableInput } from '../utils/dom.js';
import { renderBreadcrumb, updateNotificacoesBadge, NAV_ICON_SVG } from '../utils/ui.js';
import { TILE_CORES } from './dashboard.js';

// Tela central de avisos: o histórico de notificações (campanha criada,
// aviso manual do admin — ver lib/handlers/push.js) + as "pendências"
// vivas de quem está logado (atrasos de Proposta/Funil, Clientes
// Principais sem relatório no mês) +, só pra admin/gerente, a MESMA
// pendência mas quebrada por vendedor/gerente (ver
// handleGetPendenciasPorVendedor em dashboard.js), com chips clicáveis
// que notificam só aquele item específico (ou "Notificar tudo" pra
// mandar todas as pendências daquela pessoa de uma vez).

// Cada tipo de pendência de vendedor: como ler a contagem do registro
// vindo do backend, o texto do chip, a cor semântica e pra onde "Ver →"
// leva. Uma fonte só usada tanto pros chips da lista por vendedor quanto
// (parcialmente) pro resumo pessoal "Suas pendências" no topo.
const PEND_KINDS = [
    { key: 'overdueProposals', isArray: false, color: 'amber', icon: fieldIconSvg('file'), page: 'proposals',
        label: (n) => `${n} proposta${n > 1 ? 's' : ''} atrasada${n > 1 ? 's' : ''}` },
    { key: 'overdueFunil', isArray: false, color: 'orange', icon: fieldIconSvg('barChart'), page: 'funil',
        label: (n) => `${n} oportunidade${n > 1 ? 's' : ''} no Funil sem atualização` },
    { key: 'campanhasPendentes', isArray: true, color: 'blue', icon: fieldIconSvg('link'), page: 'campanhas',
        label: (n) => `${n} campanha${n > 1 ? 's' : ''} aguardando resposta` },
    { key: 'clientesPrincipaisPendentes', isArray: true, color: 'red', icon: fieldIconSvg('star'), page: 'dashboard',
        label: (n) => `${n} cliente${n > 1 ? 's' : ''} principal${n > 1 ? 'is' : ''} sem relatório este mês` }
];

function kindCount(v, kind) {
    const raw = v[kind.key];
    return kind.isArray ? (raw || []).length : (raw || 0);
}

export async function renderNotificacoesPage(options = {}) {
    const _navOk = navegacaoAtiva();
    const main = document.getElementById('main-content');
    main.innerHTML = skeletonList(4);
    const isGestor = isAdminOrGerenteUser();

    // getPendenciasPorVendedor é a chamada mais pesada (lê várias abas) —
    // sequenciada depois das outras duas, em vez de tudo num Promise.all só,
    // pra não empilhar 3 leituras pesadas ao mesmo tempo na planilha (isso
    // já chegou a estourar a cota de requisições do Sheets).
    // Central de pendências: retornos (Agenda) + lembretes, das mesmas
    // consultas e com o mesmo escopo de permissão das telas Agenda e
    // Lembretes — nada é copiado nem duplicado, só reunido aqui.
    const [notifResult, dashResult, agResult, lemResult] = await Promise.all([
        callAPI('getNotificacoes', { user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message })),
        getDashboardData().catch(() => null),
        callAPI('getAgendamentos', { user: state.currentUser }).catch(() => null),
        callAPI('getLembretesAdmin', { user: state.currentUser }).catch(() => null)
    ]);
    if (!_navOk()) return;
    const pendResult = isGestor
        ? await callAPI('getPendenciasPorVendedor', { user: state.currentUser }).catch(() => null)
        : null;
    if (!_navOk()) return;

    if (!notifResult || notifResult.status !== 'success') {
        main.innerHTML = `<div class="empty-state"><span class="empty-state-icon">🔔</span><p>${escapeHtml((notifResult && notifResult.message) || 'Não foi possível carregar as notificações.')}</p>
            <button type="button" class="secondary-button" id="notif-retry">Tentar novamente</button></div>`;
        document.getElementById('notif-retry')?.addEventListener('click', () => navigateTo('notificacoes'));
        return;
    }

    const notificacoes = notifResult.notificacoes || [];
    // Lida = arquivada: some do Histórico pra não acumular notificação
    // antiga já vista (inclusive as marcadas "✓ Lida" em sessões
    // anteriores) — só o que ainda não foi lido fica visível na lista.
    const notificacoesVisiveis = notificacoes.filter((n) => !n.lida);
    updateNotificacoesBadge(notifResult.naoLidas || 0);

    const d = (dashResult && dashResult.status === 'success' && dashResult.data) || {};
    const pendCP = (d.clientesPrincipaisPendentes || []).length;
    const minhasPendencias = [
        d.overdueProposals ? { icon: fieldIconSvg('file'), count: d.overdueProposals, label: `proposta${d.overdueProposals > 1 ? 's' : ''} atrasada${d.overdueProposals > 1 ? 's' : ''}`, page: 'proposals' } : null,
        d.overdueFunil ? { icon: fieldIconSvg('barChart'), count: d.overdueFunil, label: `oportunidade${d.overdueFunil > 1 ? 's' : ''} no Funil sem atualização`, page: 'funil' } : null,
        pendCP ? { icon: fieldIconSvg('star'), count: pendCP, label: `cliente${pendCP > 1 ? 's' : ''} principal${pendCP > 1 ? 'is' : ''} sem relatório este mês`, page: 'dashboard' } : null
    ].filter(Boolean);

    const vendedoresPend = (pendResult && pendResult.status === 'success') ? pendResult.vendedores || [] : [];
    const unidades = Array.from(new Set(vendedoresPend.map((v) => v.gerencia).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'pt-BR'));

    const totalPendenciasAtivas = isGestor
        ? vendedoresPend.reduce((sum, v) => sum + v.total, 0)
        : minhasPendencias.reduce((sum, p) => sum + p.count, 0);

    // ── Resumo pessoal ("Suas pendências") — cards clicáveis, não texto corrido ──
    const summaryCardHtml = (p) => `
        <button type="button" class="notif-summary-card" data-page="${p.page}">
            <span class="notif-summary-icon" aria-hidden="true">${p.icon}</span>
            <span class="notif-summary-count">${p.count}</span>
            <span class="notif-summary-label">${escapeHtml(p.label)}</span>
            <span class="notif-summary-cta">Ver →</span>
        </button>`;

    // ── Histórico ── (classe própria — .camp-card é usado em outras telas
    // e é só sombra, sem borda; aqui precisa da mesma linguagem visual dos
    // cards/linhas acima, senão desaparece contra o fundo)
    const notifRow = (n) => `
        <div class="notif-history-row${n.lida ? '' : ' notif-history-row-unread'}" data-notif-id="${escapeHtml(n.id)}">
            <div class="notif-history-head">
                <strong>${escapeHtml(n.titulo || 'Notificação')}</strong>
                <span style="display:flex;align-items:center;gap:0.5rem;flex-shrink:0">
                    ${!n.lida ? '<span class="notif-history-badge">Nova</span>' : ''}
                    <button type="button" class="text-link notif-history-lida" data-lida-id="${escapeHtml(n.id)}" title="Marcar como lida e arquivar" aria-label="Marcar como lida e arquivar">✓ Lida</button>
                </span>
            </div>
            ${n.corpo ? `<p class="notif-history-body">${escapeHtml(n.corpo)}</p>` : ''}
            <p class="notif-history-date">${escapeHtml(n.criadaEm || '')}</p>
        </div>`;

    // ── Linha compacta por vendedor/gerente ──
    const vendorRowHtml = (v) => {
        const chips = PEND_KINDS.map((kind) => {
            const n = kindCount(v, kind);
            if (!n) return '';
            return `<button type="button" class="notif-chip notif-chip-${kind.color}" data-notify-vendor="${escapeHtml(v.nome)}" data-notify-kind="${kind.key}" aria-label="Notificar ${escapeHtml(v.nome)} sobre ${escapeHtml(kind.label(n))}">
                <span class="notif-chip-bell" aria-hidden="true">${fieldIconSvg('bell')}</span>${escapeHtml(kind.label(n))}
            </button>`;
        }).join('');
        return `
        <div class="notif-vendor-row${v.total ? '' : ' notif-vendor-row-ok'}">
            <div class="notif-vendor-header">
                <div class="notif-vendor-id">
                    <span class="notif-vendor-avatar" aria-hidden="true">${escapeHtml(getInitials(v.nome))}</span>
                    <span class="notif-vendor-name">${escapeHtml(v.nome)}</span>
                    ${v.gerencia ? `<span class="notif-vendor-unit">${escapeHtml(v.gerencia)}</span>` : ''}
                </div>
                ${v.total
                    ? `<div class="notif-vendor-actions">
                        <span class="notif-vendor-total" aria-label="${v.total} pendências no total">${v.total}</span>
                        <button type="button" class="text-link" data-notify-all="${escapeHtml(v.nome)}" aria-label="Notificar tudo pra ${escapeHtml(v.nome)}">Notificar tudo</button>
                    </div>`
                    : '<span class="camp-tag-ok">✓ Em dia</span>'}
            </div>
            ${v.total ? `<div class="notif-vendor-chips">${chips}</div>` : ''}
        </div>`;
    };

    const renderVendorList = () => {
        const container = document.getElementById('notif-vendor-list');
        if (!container) return;
        const search = (document.getElementById('notif-search')?.value || '').trim().toLowerCase();
        const unidade = document.getElementById('notif-unit-filter')?.value || '';
        const filtrados = vendedoresPend.filter((v) =>
            (!search || v.nome.toLowerCase().includes(search)) &&
            (!unidade || v.gerencia === unidade));
        container.innerHTML = filtrados.length
            ? filtrados.map(vendorRowHtml).join('')
            : '<p class="helper-text">Nenhum vendedor/gerente encontrado.</p>';
        wireVendorList(container);
    };

    const wireVendorList = (container) => {
        container.querySelectorAll('[data-notify-kind]').forEach((chip) => {
            chip.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const v = vendedoresPend.find((x) => x.nome === chip.dataset.notifyVendor);
                const kind = PEND_KINDS.find((k) => k.key === chip.dataset.notifyKind);
                if (!v || !kind) return;
                const n = kindCount(v, kind);
                const primeiroNome = v.nome.split(' ')[0];
                openComposeNotificationModal({
                    destinatario: v.nome,
                    body: `Oi ${primeiroNome}! Você está com ${kind.label(n)}. Por favor, atualize o quanto antes.`
                });
            });
        });
        container.querySelectorAll('[data-notify-all]').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const v = vendedoresPend.find((x) => x.nome === btn.dataset.notifyAll);
                if (!v) return;
                const partes = PEND_KINDS.map((k) => { const n = kindCount(v, k); return n ? k.label(n) : ''; }).filter(Boolean);
                const primeiroNome = v.nome.split(' ')[0];
                openComposeNotificationModal({
                    destinatario: v.nome,
                    body: `Oi ${primeiroNome}! Você está com pendências: ${partes.join(', ')}. Por favor, atualize o quanto antes.`
                });
            });
        });
    };

    // ── Central de pendências: Vencidas / Hoje / Próximas / Avisos ──────
    const hoje0 = new Date(); hoje0.setHours(0, 0, 0, 0);
    const pendFalhas = [];
    if (!agResult || agResult.status !== 'success') pendFalhas.push('os retornos');
    if (!lemResult || lemResult.status !== 'success') pendFalhas.push('os lembretes');
    const eu = String(state.currentUser?.name || '').trim().toLowerCase();
    let pendItens = [
        ...(((agResult && agResult.agendamentos) || []).filter((a) => a.status === 'Pendente').map((a) => ({
            kind: 'retorno', id: String(a.id), titulo: a.cliente || 'Cliente', cidade: a.cidade || '',
            pessoa: a.vendedor || a.criadoPorNome || '', data: a.dataAgendada || '', obs: a.observacao || '',
            campanha: !!a.campanhaOrigemId, cliente: a.cliente || ''
        }))),
        ...(((lemResult && lemResult.lembretes) || []).filter((l) => l.status === 'Pendente').map((l) => ({
            kind: 'lembrete', id: String(l.id), titulo: l.texto || 'Lembrete', cidade: '',
            pessoa: (l.destinatarios || []).join(', '), data: l.dataAlvo || '', obs: '',
            recorrente: !!(l.recorrencia && l.recorrencia !== 'nenhuma'),
            meu: (l.destinatarios || []).some((d) => String(d).trim().toLowerCase() === eu)
        })))
    ].map((i) => {
        // parseDisplayDate devolve meio-dia — zera a hora pra comparar dias.
        const d = parseDisplayDate(i.data);
        if (d) d.setHours(0, 0, 0, 0);
        return { ...i, _d: d };
    }).filter((i) => i._d);
    // Admin/gerente veem a equipe (mesmo escopo de hoje); "Só os meus"
    // filtra pelo próprio nome.
    let soMeus = false;
    const ehMeu = (i) => (i.kind === 'lembrete' ? i.meu : String(i.pessoa || '').trim().toLowerCase() === eu || !i.pessoa);
    const grupos = () => {
        const base = soMeus ? pendItens.filter(ehMeu) : pendItens;
        const ord = (a, b) => a._d - b._d || String(a.titulo).localeCompare(String(b.titulo), 'pt-BR');
        return {
            vencidas: base.filter((i) => i._d < hoje0).sort(ord),
            hoje: base.filter((i) => i._d.getTime() === hoje0.getTime()).sort(ord),
            proximas: base.filter((i) => i._d > hoje0).sort(ord)
        };
    };
    let avisosCount = notificacoesVisiveis.length;
    const g0 = grupos();
    // options.tab: notificação "Retorno hoje" abre direto na aba Hoje.
    if (options && ['vencidas', 'hoje', 'proximas', 'avisos', 'atencao'].includes(options.tab)) state.pendTab = options.tab;
    let pendTab = state.pendTab || (g0.vencidas.length ? 'vencidas' : g0.hoje.length ? 'hoje' : g0.proximas.length ? 'proximas' : 'avisos');
    const PEND_COR = { retorno: '#a855f7', lembrete: TILE_CORES.lembretes };
    const amanhaIso = () => { const d = new Date(); d.setDate(d.getDate() + 1); return d.toISOString().slice(0, 10); };
    const pendCardHtml = (i, vencida) => `
        <div class="card pend-item${vencida ? ' is-vencida' : ''}" data-pend-kind="${i.kind}" data-pend-id="${escapeHtml(i.id)}" style="--pend-cor:${vencida ? '#dc2626' : PEND_COR[i.kind]}">
            <div class="pend-top">
                <div class="pend-title">
                    <span class="pend-kind" style="color:${PEND_COR[i.kind]}">${i.kind === 'retorno' ? (i.campanha ? '🔗 Prazo de campanha' : '📍 Retorno') : `⏰ Lembrete${i.recorrente ? ' (repete)' : ''}`}</span>
                    <strong>${escapeHtml(i.titulo)}</strong>
                </div>
                ${vencida ? '<span class="status-tag erro">Vencido</span>' : ''}
            </div>
            <p class="pend-meta">${escapeHtml(['📅 ' + i.data, i.cidade, i.pessoa ? '👤 ' + i.pessoa : '', i.obs].filter(Boolean).join(' · '))}</p>
            <div class="pend-actions">
                <button type="button" class="mini-button" data-pend-concluir>✅ Concluir</button>
                <button type="button" class="mini-button" data-pend-adiar>⏩ Adiar</button>
                <button type="button" class="text-link" data-pend-cal>📅 Ver no calendário</button>
            </div>
            <div class="pend-adiar-row" hidden>
                <label class="sr-only" for="pend-data-${escapeHtml(i.kind + i.id)}">Nova data</label>
                <input type="date" id="pend-data-${escapeHtml(i.kind + i.id)}" value="${amanhaIso()}" min="${new Date().toISOString().slice(0, 10)}">
                <button type="button" class="mini-button" data-pend-salvar-data>Salvar</button>
                <button type="button" class="text-link" data-pend-cancelar-data>Cancelar</button>
            </div>
        </div>`;

    function renderPendTabs() {
        const g = grupos();
        const tabsEl = document.getElementById('pend-tabs');
        const panel = document.getElementById('pend-panel');
        const avisosEl = document.getElementById('pend-avisos');
        if (!tabsEl || !panel) return;
        const abas = [
            { key: 'vencidas', label: 'Vencidas', n: g.vencidas.length, danger: true },
            { key: 'hoje', label: 'Hoje', n: g.hoje.length },
            { key: 'proximas', label: 'Próximas', n: g.proximas.length },
            { key: 'avisos', label: 'Avisos', n: avisosCount },
            // Propostas paradas + clientes sem visita (+ mapa da equipe pro
            // admin) — saíram do Início pra ele ficar limpo.
            { key: 'atencao', label: 'Atenção', n: (() => { const c = contarAtencao(); return c.paradas + c.esquecidos; })() }
        ];
        tabsEl.innerHTML = abas.map((a) => `
            <button type="button" class="pend-tab${pendTab === a.key ? ' is-active' : ''}${a.danger && a.n ? ' is-danger' : ''}" role="tab" aria-selected="${pendTab === a.key}" data-pend-tab="${a.key}" aria-label="${a.label}: ${a.n}">
                <strong>${a.n}</strong><span>${a.label}</span>
            </button>`).join('');
        tabsEl.querySelectorAll('[data-pend-tab]').forEach((b) => b.addEventListener('click', () => {
            pendTab = b.dataset.pendTab; state.pendTab = pendTab; renderPendTabs();
        }));
        if (avisosEl) avisosEl.hidden = pendTab !== 'avisos';
        if (pendTab === 'avisos') { panel.innerHTML = ''; return; }
        if (pendTab === 'atencao') { desenharAtencao(panel); return; }
        const lista = g[pendTab];
        const vazio = { vencidas: 'Nada vencido. 🎉', hoje: 'Nada para hoje.', proximas: 'Nenhuma pendência daqui pra frente.' }[pendTab];
        const alsoHtml = pendTab === 'vencidas' && (d.overdueProposals || d.overdueFunil)
            ? `<div class="pend-also">Também em atraso: ${[
                d.overdueProposals ? `<button type="button" class="text-link" data-pend-page="proposals">${d.overdueProposals} proposta${d.overdueProposals > 1 ? 's' : ''} →</button>` : '',
                d.overdueFunil ? `<button type="button" class="text-link" data-pend-page="funil">${d.overdueFunil} no Funil sem atualização →</button>` : ''
            ].filter(Boolean).join(' · ')}</div>` : '';
        panel.innerHTML = `
            ${isGestor ? `<label class="pend-so-meus"><input type="checkbox" id="pend-so-meus" ${soMeus ? 'checked' : ''}> Só os meus</label>` : ''}
            ${alsoHtml}
            ${lista.length ? lista.map((i) => pendCardHtml(i, pendTab === 'vencidas')).join('') : `<div class="empty-state"><p>${vazio}</p></div>`}
            <button type="button" class="pend-gerenciar" data-pend-page="lembretes"><span>⚙️ <b>Gerenciar lembretes</b><small>Criar, editar, filtrar e ver o histórico</small></span><span aria-hidden="true">›</span></button>`;
        document.getElementById('pend-so-meus')?.addEventListener('change', (e) => { soMeus = e.target.checked; renderPendTabs(); });
        panel.querySelectorAll('[data-pend-page]').forEach((b) => b.addEventListener('click', () => navigateTo(b.dataset.pendPage)));
        panel.querySelectorAll('[data-pend-id]').forEach(wirePendCard);
        panel.querySelectorAll('.pend-item[data-pend-kind="lembrete"]').forEach((card) => {
            card.addEventListener('click', async (e) => {
                if (e.target.closest('button, a, input, label, .pend-adiar-row')) return;
                const l = ((lemResult && lemResult.lembretes) || []).find((x) => String(x.id) === card.dataset.pendId);
                if (!l) return;
                const { abrirResumoLembreteDe } = await import('./lembretes.js');
                abrirResumoLembreteDe(l, [...card.querySelectorAll('[data-pend-concluir], [data-pend-adiar]')]);
            });
        });
    }

    function acharItem(card) {
        return pendItens.find((x) => x.kind === card.dataset.pendKind && x.id === card.dataset.pendId);
    }
    function wirePendCard(card) {
        const item = acharItem(card);
        if (!item) return;
        const adiarRow = card.querySelector('.pend-adiar-row');
        card.querySelector('[data-pend-cal]').addEventListener('click', () => {
            navigateTo('calendar', { openDay: item._d.getDate(), openMonth: item._d.getMonth(), openYear: item._d.getFullYear() });
        });
        card.querySelector('[data-pend-adiar]').addEventListener('click', () => { adiarRow.hidden = !adiarRow.hidden; });
        card.querySelector('[data-pend-cancelar-data]').addEventListener('click', () => { adiarRow.hidden = true; });
        card.querySelector('[data-pend-salvar-data]').addEventListener('click', async (ev) => {
            const iso = adiarRow.querySelector('input[type="date"]').value;
            if (!iso) { showToast('Escolha a nova data.', true); return; }
            const btn = ev.currentTarget;
            setSaving(true, btn, 'Salvando...');
            const r = item.kind === 'retorno'
                ? await callAPI('updateAgendamento', { id: item.id, dataAgendada: iso, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }))
                : await callAPI('updateLembreteAdmin', { id: item.id, dataAlvo: iso, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
            if (!r || r.status !== 'success') { setSaving(false, btn); showToast((r && r.message) || 'Não foi possível adiar.', true); return; }
            const [y, m, dd] = iso.split('-').map(Number);
            item._d = new Date(y, m - 1, dd);
            item.data = `${String(dd).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
            sincronizarCaches(item, { data: item.data });
            showToast(`Adiado para ${item.data}.`);
            renderPendTabs();
        });
        card.querySelector('[data-pend-concluir]').addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            setSaving(true, btn, 'Concluindo...');
            const r = item.kind === 'retorno'
                ? await callAPI('updateAgendamento', { id: item.id, status: 'Concluido', user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }))
                : await callAPI('updateLembreteAdmin', { id: item.id, status: 'Concluido', user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
            if (!r || r.status !== 'success') { setSaving(false, btn); showToast((r && r.message) || 'Não foi possível concluir.', true); return; }
            pendItens = pendItens.filter((x) => x !== item);
            sincronizarCaches(item, { concluido: true });
            renderPendTabs();
            if (item.kind === 'retorno') {
                // Mesmo convite do fluxo da Agenda ("registrar a visita?"),
                // como botão no aviso em vez de confirm() nativo.
                showToast('Retorno concluído.', false, () => navigateTo('visit-new', { prefill: { Cliente: item.cliente, Cidade: item.cidade } }), { acao: 'Registrar visita', sub: item.cliente || '' });
            } else {
                showToast(item.recorrente ? 'Lembrete concluído — a próxima ocorrência entra no lugar.' : 'Lembrete concluído.');
                if (item.recorrente) setTimeout(() => navigateTo('notificacoes'), 1200);
            }
        });
    }
    // Mantém Agenda/Lembretes/Início coerentes com o que mudou aqui, sem
    // esperar o próximo carregamento.
    function sincronizarCaches(item, { data, concluido }) {
        if (item.kind === 'retorno') {
            const a = (state.agendamentos || []).find((x) => String(x.id) === item.id);
            if (a) { if (concluido) a.status = 'Concluido'; if (data) a.dataAgendada = data; }
        } else {
            saveCache('lembretesAdmin', null);
        }
        saveCache('dashboard', null);
    }

    main.innerHTML = `
        ${renderBreadcrumb([{ label: 'Início', page: 'dashboard' }, { label: 'Notificações' }])}
        <div class="page-header">
            <div class="page-header-title-group">
                <span class="page-header-icon" style="background:${TILE_CORES.notificacoes}" aria-hidden="true">${NAV_ICON_SVG.notificacoes}</span>
                <div>
                    <h2>Notificações</h2>
                    <p class="page-subtitle">O que você tem a fazer: retornos e lembretes por data, e os avisos</p>
                </div>
            </div>
            <div class="page-header-actions">
                ${notifResult.naoLidas ? '<button type="button" class="text-link" id="notif-marcar-todas">Marcar todas como lidas</button>' : ''}
                ${isGestor ? '<button type="button" class="primary-btn" id="notif-compose">+ Nova notificação</button>' : ''}
            </div>
        </div>

        <div class="pend-afazer-h"><b>📋 A fazer</b><span>Conclua ou adie aqui mesmo</span></div>
        <div class="pend-tabs" role="tablist" aria-label="A fazer" id="pend-tabs"></div>
        ${pendFalhas.length ? `<p class="helper-text pend-falha">⚠️ Não foi possível carregar ${escapeHtml(pendFalhas.join(' e '))} agora — os números das abas podem estar incompletos. Puxe para atualizar.</p>` : ''}
        <div id="pend-panel" role="tabpanel"></div>

        <div id="pend-avisos" hidden>
        ${minhasPendencias.length ? `
        <h3 class="dash-section-heading">SUAS PENDÊNCIAS</h3>
        <div class="notif-summary-grid">${minhasPendencias.map(summaryCardHtml).join('')}</div>` : ''}

        <h3 class="dash-section-heading" style="margin-top:0.9rem">HISTÓRICO <span class="helper-text" style="text-transform:none;font-weight:500" id="notif-hist-count">(${notificacoesVisiveis.length})</span></h3>
        ${notificacoesVisiveis.length === 0
            ? '<div class="empty-state"><span class="empty-state-icon">🔔</span><p>Nenhuma notificação pendente. As lidas ficam arquivadas.</p></div>'
            : `<div class="camp-cards">${notificacoesVisiveis.map(notifRow).join('')}</div>`}

        ${isGestor ? `
        <h3 class="dash-section-heading" style="margin-top:0.9rem">PENDÊNCIAS POR VENDEDOR/GERENTE</h3>
        ${vendedoresPend.length ? `
        <div class="notif-toolbar">
            <input type="text" id="notif-search" placeholder="Buscar por nome..." aria-label="Buscar vendedor por nome">
            ${unidades.length > 1 ? `<select id="notif-unit-filter" aria-label="Filtrar por unidade">
                <option value="">Todas as unidades</option>
                ${unidades.map((u) => `<option value="${escapeHtml(u)}">${escapeHtml(u)}</option>`).join('')}
            </select>` : ''}
        </div>
        <div class="notif-vendor-list" id="notif-vendor-list"></div>
        ` : '<p class="helper-text">Nenhum vendedor/gerente pra mostrar.</p>'}
        ` : ''}
        </div>
    `;
    renderPendTabs();

    if (isGestor && vendedoresPend.length) {
        renderVendorList();
        document.getElementById('notif-search')?.addEventListener('input', renderVendorList);
        document.getElementById('notif-unit-filter')?.addEventListener('change', renderVendorList);
    }

    main.querySelectorAll('.notif-summary-card').forEach((btn) => {
        btn.addEventListener('click', () => navigateTo(btn.dataset.page));
    });

    main.querySelectorAll('[data-notif-id]').forEach((row) => {
        row.addEventListener('click', async () => {
            const n = notificacoes.find((x) => x.id === row.dataset.notifId);
            if (n && !n.lida) {
                callAPI('marcarNotificacaoLida', { id: n.id, user: state.currentUser }).catch(() => {});
            }
            navigateTo((n && n.page) || 'dashboard', (n && n.params) || {});
        });
    });

    // "✓ Lida" arquiva (some da lista na hora) sem abrir/navegar pra tela
    // da notificação — útil pra limpar itens de teste ou já resolvidos sem
    // precisar clicar em cada um pra "visitar".
    main.querySelectorAll('[data-lida-id]').forEach((btn) => {
        btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const id = btn.dataset.lidaId;
            const n = notificacoes.find((x) => x.id === id);
            if (n && !n.lida) {
                callAPI('marcarNotificacaoLida', { id, user: state.currentUser }).catch(() => {});
            }
            btn.closest('[data-notif-id]')?.remove();
            const restantes = document.querySelectorAll('#pend-avisos [data-notif-id]').length;
            avisosCount = restantes;
            const histCount = document.getElementById('notif-hist-count');
            if (histCount) histCount.textContent = `(${restantes})`;
            const tabAvisos = document.querySelector('[data-pend-tab="avisos"] strong');
            if (tabAvisos) tabAvisos.textContent = String(restantes);
            updateNotificacoesBadge(restantes);
        });
    });

    document.getElementById('notif-marcar-todas')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        setSaving(true, btn, 'Marcando...');
        await callAPI('marcarNotificacaoLida', { all: true, user: state.currentUser }).catch(() => {});
        navigateTo('notificacoes');
    });

    document.getElementById('notif-compose')?.addEventListener('click', () => openComposeNotificationModal());

    addScrollTop();
}

async function openComposeNotificationModal(prefill) {
    const fd = await ensureFormData().then((r) => r.data).catch(() => null);
    const vendedores = ((fd && fd.vendedores) || []).filter((v) => v.nome).map((v) => v.nome);

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card" style="text-align:left;max-width:420px">
            <h3 style="margin-top:0">🔔 Nova notificação</h3>
            <div class="form-group full-width">
                <label for="cn-destinatario">Destinatário</label>
                <div class="searchable-select">
                    <input type="text" id="cn-destinatario" placeholder="Busque o vendedor/gerente" autocomplete="off" value="${escapeHtml((prefill && prefill.destinatario) || '')}">
                    <div class="searchable-select-menu" id="cn-destinatario-menu"></div>
                </div>
            </div>
            <div class="form-group full-width">
                <label for="cn-title">Título (opcional)</label>
                <input type="text" id="cn-title" placeholder="🔔 Aviso do administrador" maxlength="80">
            </div>
            <div class="form-group full-width">
                <label for="cn-body">Mensagem</label>
                <textarea id="cn-body" rows="4" placeholder="Ex.: Preciso que você atualize o Funil hoje ainda." maxlength="300">${escapeHtml((prefill && prefill.body) || '')}</textarea>
            </div>
            <div class="form-actions full-width" style="display:flex;gap:0.5rem">
                <button type="button" class="secondary-button" id="cn-cancel">Fechar</button>
                <button type="button" class="primary-button" id="cn-send">Enviar</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('#cn-cancel').addEventListener('click', close);

    initializeSearchableInput({
        input: overlay.querySelector('#cn-destinatario'),
        menu: overlay.querySelector('#cn-destinatario-menu'),
        items: vendedores,
        allowFreeText: false
    });

    overlay.querySelector(prefill ? '#cn-body' : '#cn-destinatario').focus();

    overlay.querySelector('#cn-send').addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        const destinatario = overlay.querySelector('#cn-destinatario').value.trim();
        if (!destinatario) { showToast('Escolha o destinatário.', true); return; }
        const body = overlay.querySelector('#cn-body').value.trim();
        if (!body) { showToast('Escreva a mensagem.', true); return; }
        const title = overlay.querySelector('#cn-title').value.trim();
        setSaving(true, btn, 'Enviando...');
        const r = await callAPI('sendPushNotification', { toEmail: destinatario, title, body, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
        if (r && r.status === 'success') {
            showToast(r.message || 'Notificação enviada.');
            close();
            navigateTo('notificacoes');
        } else {
            showToast((r && r.message) || 'Não foi possível enviar.', true);
            setSaving(false, btn);
        }
    });
}
