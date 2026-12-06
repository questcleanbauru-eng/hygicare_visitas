// Cartão de filtros compacto, no mesmo padrão da tela de Visitas (classes
// vf2-* em css/pages/visits.css): cabeçalho "Filtros (N ativos)" com
// Ocultar/Mostrar, os filtros principais sempre à vista, "+ Mais filtros"
// pro resto e chips removíveis dos filtros ativos. Usado em Propostas e
// Funil — Visitas tem a versão original, escrita direto em visits.js.
import { state } from '../app.js';
import { escapeHtml } from './format.js';

// Abre/fecha o painel e o "Mais filtros", lembrando a escolha enquanto o
// app está aberto (state[openKey] / state[moreOpenKey]). Sem escolha ainda:
// fechado no celular; "Mais filtros" aberto só se já tiver algo preenchido.
export function wireCompactFilter({ toggleId, panelId, moreBtnId, morePanelId, moreLabel, openKey, moreOpenKey, moreIds }) {
    const toggle = document.getElementById(toggleId);
    const panel = document.getElementById(panelId);
    const isMobile = window.matchMedia('(max-width: 640px)').matches;
    const setCollapsed = (collapsed) => {
        if (!toggle || !panel) return;
        panel.hidden = collapsed;
        toggle.setAttribute('aria-expanded', String(!collapsed));
        toggle.textContent = collapsed ? 'Mostrar' : 'Ocultar';
    };
    setCollapsed(typeof state[openKey] === 'boolean' ? !state[openKey] : isMobile);
    toggle?.addEventListener('click', () => {
        const collapsed = !panel.hidden;
        state[openKey] = !collapsed;
        setCollapsed(collapsed);
    });

    const moreBtn = document.getElementById(moreBtnId);
    const morePanel = document.getElementById(morePanelId);
    const setMore = (open) => {
        if (!moreBtn || !morePanel) return;
        morePanel.hidden = !open;
        moreBtn.setAttribute('aria-expanded', String(open));
        moreBtn.textContent = open ? '− Menos filtros' : moreLabel;
    };
    moreBtn?.addEventListener('click', () => {
        state[moreOpenKey] = morePanel.hidden;
        setMore(morePanel.hidden);
    });
    setMore(typeof state[moreOpenKey] === 'boolean'
        ? state[moreOpenKey]
        : (moreIds || []).some((id) => document.getElementById(id)?.value));
}

// Lista os filtros com valor (labels: { id: 'Rótulo' }) + extras
// ([{ id, label, texto }], ex.: Ano), desenha os chips e atualiza o título.
// onRemove(id) é chamado ao tocar no ✕ de um chip.
export function renderFilterChips({ chipsId, listId, titleId, labels, extras = [], onRemove }) {
    const box = document.getElementById(chipsId);
    const list = document.getElementById(listId);
    const title = document.getElementById(titleId);
    if (!box || !list) return 0;
    const ativos = [];
    Object.keys(labels).forEach((id) => {
        const el = document.getElementById(id);
        if (!el || !el.value) return;
        let texto = el.value;
        if (el.tagName === 'SELECT') texto = el.options[el.selectedIndex]?.text || el.value;
        else if (el.type === 'date') texto = el.value.split('-').reverse().join('/');
        else texto = el.value.split(',').filter(Boolean).join(', ');
        ativos.push({ id, label: labels[id], texto });
    });
    ativos.push(...extras.filter(Boolean));
    if (title) title.textContent = ativos.length ? `Filtros (${ativos.length} ativo${ativos.length === 1 ? '' : 's'})` : 'Filtros';
    box.hidden = !ativos.length;
    list.innerHTML = ativos.map((f) => `
        <span class="vf2-chip">${escapeHtml(f.label)}: ${escapeHtml(f.texto)}
            <button type="button" data-chip-remove="${escapeHtml(f.id)}" aria-label="Remover filtro ${escapeHtml(f.label)}">✕</button>
        </span>`).join('');
    list.querySelectorAll('[data-chip-remove]').forEach((btn) => btn.addEventListener('click', () => onRemove(btn.dataset.chipRemove)));
    return ativos.length;
}
