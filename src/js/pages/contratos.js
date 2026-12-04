import { state, navigateTo } from '../app.js';
import { callAPI, saveCache, loadCache, ensureFormData, attemptOrQueue } from '../api.js';
import { escapeHtml, isAdminOrGerenteUser, normalizeContrato, formatInputDateFromDisplay, filterLabelHtml, multiCheckFilterFieldHtml, clienteSearchItem, findClienteByNome, fieldIconSvg } from '../utils/format.js';
import {
    debounce, initializeSearchableInput, renderDetailRow, actionIcon, showToast,
    loadingState, skeletonDetail, addScrollTop, openExternal, setSaving,
    wireMultiCheckFilter, syncMultiCheckFilterLabel
} from '../utils/dom.js';
import { initPullToRefresh, renderBreadcrumb, ensureStyles, NAV_ICON_SVG } from '../utils/ui.js';
import { TILE_CORES } from './dashboard.js';

// "anexo" só conta se for um link http(s) de verdade — contratos antigos
// têm texto/rabisco no campo que não abre nada.
function anexoUrl(c) {
    const v = String((c && c.anexo) || '').trim();
    return /^https?:\/\//i.test(v) ? v : '';
}

function situacaoLabel(c) {
    if (c.encerrado) return 'Encerrado';
    if (c.vencido) return 'Vencido';
    if (c.venceEmBreve) return 'Vence em breve';
    return 'Ativo';
}

const ANEXO_MIME_RE = /^(application\/pdf|application\/msword|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document)$/;

// "Outros anexos" (aditivos, comprovantes...) — complementa o campo Anexo
// (singular, o contrato principal). Lista re-renderizada por completo a
// cada mudança; quem chama decide o que fazer ao remover (só tirar do
// array local, ou já persistir — ver renderContratoDetailPage).
function renderAnexosBlock(wrapEl, anexos, { onRemove } = {}) {
    if (!wrapEl) return;
    wrapEl.innerHTML = anexos.length
        ? anexos.map((a, i) => `
            <div class="ct-anexo-item">
                <span class="ct-anexo-name">📎 ${escapeHtml(a.nome || 'Anexo')}</span>
                <div class="ct-anexo-actions">
                    <button type="button" class="mini-button" data-anexo-ver="${i}">Ver</button>
                    <button type="button" class="mini-button mini-button-danger" data-anexo-del="${i}">Remover</button>
                </div>
            </div>`).join('')
        : `<p class="helper-text ct-anexos-empty">Nenhum anexo extra ainda.</p>`;
    wrapEl.querySelectorAll('[data-anexo-ver]').forEach((btn) => {
        btn.addEventListener('click', () => openExternal(anexos[Number(btn.dataset.anexoVer)]?.url));
    });
    wrapEl.querySelectorAll('[data-anexo-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const i = Number(btn.dataset.anexoDel);
            const item = anexos[i];
            if (!item || !onRemove) return;
            if (!confirm(`Remover "${item.nome || 'anexo'}"?`)) return;
            await onRemove(i, item);
        });
    });
}

// Sobe um ou mais arquivos pro Drive (mesma pasta do anexo principal) e
// chama onEach({nome, url}) pra cada um que der certo — quem chama decide
// se guarda só localmente (forms) ou já persiste na hora (detalhe).
async function uploadContratoAnexos(files, { cliente, onEach }) {
    for (const file of files) {
        if (!ANEXO_MIME_RE.test(file.type)) { showToast(`"${file.name}": selecione um PDF ou Word.`, true); continue; }
        if (file.size > 4 * 1024 * 1024) { showToast(`"${file.name}": arquivo muito grande (máx. ~4 MB).`, true); continue; }
        try {
            const dataUrl = await new Promise((resolve, reject) => {
                const fr = new FileReader();
                fr.onload = () => resolve(fr.result);
                fr.onerror = () => reject(new Error('Falha ao ler o arquivo.'));
                fr.readAsDataURL(file);
            });
            const r = await callAPI('uploadContratoPdf', { pdf: dataUrl, cliente, user: state.currentUser });
            if (r && r.status === 'success' && r.anexo) {
                await onEach({ nome: file.name, url: r.anexo });
            } else {
                showToast((r && r.message) || `Não foi possível enviar "${file.name}".`, true);
            }
        } catch (e) {
            showToast(e.message || `Falha ao enviar "${file.name}".`, true);
        }
    }
}

export function fillContratosContent(mainContent, contratos) {
    const normalized = (contratos || []).map(normalizeContrato);
    const isAdmGer = isAdminOrGerenteUser();
    const isAdmin = (state.currentUser?.profile || '').toLowerCase() === 'admin';
    const availableCities = Array.from(new Set(normalized.map((c) => c.cidade).filter(Boolean))).sort();
    const availableVendors = Array.from(new Set(normalized.map((c) => c.vendedor).filter(Boolean))).sort();

    // Edição rápida (só admin, só desktop): lista à esquerda + form completo
    // do contrato à direita, na mesma tela.
    let quickEdit = isAdmin && (() => { try { return localStorage.getItem('contratos_quick_edit') === '1'; } catch (e) { return false; } })();
    let qeSelectedId = null;
    const qeActive = () => quickEdit && isAdmin && window.innerWidth >= 1024;

    mainContent.innerHTML = `
        <div class="page-header">
            <div class="page-header-title-group">
                <span class="page-header-icon" style="background:${TILE_CORES.contratos}" aria-hidden="true">${NAV_ICON_SVG.contratos}</span>
                <div>
                    <h2>Contratos</h2>
                    <p class="page-subtitle">Contratos ativos e vencimentos</p>
                </div>
            </div>
            <div class="page-header-actions">
                ${isAdmin ? `<button type="button" class="text-link qe-toggle${quickEdit ? ' is-on' : ''}" id="ct-qe-toggle" title="Editar na mesma tela, um contrato após o outro">⚡ Edição rápida</button>` : ''}
                <button class="primary-btn" id="btn-new-contrato" type="button" ${state.canCreateProposalFunil ? '' : 'disabled title="Peça ao administrador para liberar a criação de contratos."'}>+ Novo</button>
            </div>
        </div>
        <div class="search-bar-wrapper">
            <div class="search-bar-input-group">
                <span class="search-bar-icon">🔍</span>
                <input type="text" id="ct-search" placeholder="Buscar cliente, cidade ou vendedor..." class="form-input">
            </div>
        </div>
        <div class="card visits-filter-card">
            <div class="visits-filter-header">
                <strong>Filtros</strong>
                <div class="visits-filter-header-actions">
                    <button type="button" class="text-link" id="ct-filter-clear">Limpar</button>
                    <button type="button" class="mini-button" id="ct-filter-toggle">Ocultar</button>
                </div>
            </div>
            <div class="visits-filter-grid" id="ct-filter-panel">
                <div class="form-group">
                    <label for="ct-situacao">${filterLabelHtml('Situação')}</label>
                    <select id="ct-situacao">
                        <option value="">Todas</option>
                        <option value="vence-breve">Vence em breve</option>
                        <option value="vencido">Vencido</option>
                        <option value="ativo">Ativo</option>
                        <option value="encerrado">Encerrado</option>
                    </select>
                </div>
                ${multiCheckFilterFieldHtml('Cidade', 'ct-cidade', 'Todas')}
                ${isAdmGer ? multiCheckFilterFieldHtml('Vendedor', 'ct-vendor') : ''}
                <div class="form-group">
                    <label for="ct-anexo">${filterLabelHtml('Anexo')}</label>
                    <select id="ct-anexo">
                        <option value="">Todos</option>
                        <option value="tem">Tem anexo</option>
                        <option value="falta">Falta anexar</option>
                    </select>
                </div>
                <div class="form-group">
                    <label for="ct-assinado">${filterLabelHtml('Assinado')}</label>
                    <select id="ct-assinado">
                        <option value="">Todos</option>
                        <option value="Sim">Sim</option>
                        <option value="Nao">Não</option>
                    </select>
                </div>
                <div class="form-group">
                    <label for="ct-pausado">${filterLabelHtml('Pausado')}</label>
                    <select id="ct-pausado">
                        <option value="">Todos</option>
                        <option value="Sim">Sim</option>
                        <option value="Nao">Não</option>
                    </select>
                </div>
            </div>
        </div>
        <div id="contratos-list-container"></div>
    `;

    const filterToggle = document.getElementById('ct-filter-toggle');
    const filterPanel = document.getElementById('ct-filter-panel');
    const isMobile = window.matchMedia('(max-width: 640px)').matches;
    let collapsed = isMobile;
    filterPanel.classList.toggle('collapsed', collapsed);
    filterToggle.textContent = collapsed ? 'Mostrar' : 'Ocultar';
    filterToggle.addEventListener('click', () => {
        collapsed = !collapsed;
        filterPanel.classList.toggle('collapsed', collapsed);
        filterToggle.textContent = collapsed ? 'Mostrar' : 'Ocultar';
    });

    const renderFiltered = () => {
        const search   = document.getElementById('ct-search')?.value.trim().toLowerCase() || '';
        const situacao = document.getElementById('ct-situacao')?.value || '';
        const cidade   = (document.getElementById('ct-cidade')?.value || '').split(',').filter(Boolean);
        const vendor   = (document.getElementById('ct-vendor')?.value || '').split(',').filter(Boolean);
        const anexoF   = document.getElementById('ct-anexo')?.value || '';
        const assinadoF = document.getElementById('ct-assinado')?.value || '';
        const pausadoF = document.getElementById('ct-pausado')?.value || '';

        const filtered = normalized.filter((c) => {
            const matchSearch = !search || [c.cliente, c.cidade, c.unidade, c.vendedor].some((v) => String(v || '').toLowerCase().includes(search));
            const matchCidade = !cidade.length || cidade.includes(c.cidade);
            const matchVendor = !vendor.length || vendor.includes(c.vendedor);
            const matchSituacao = !situacao
                || (situacao === 'vencido' && c.vencido)
                || (situacao === 'vence-breve' && c.venceEmBreve)
                || (situacao === 'ativo' && !c.encerrado && !c.vencido && !c.venceEmBreve)
                || (situacao === 'encerrado' && c.encerrado);
            const matchAnexo = !anexoF
                || (anexoF === 'tem' && !!anexoUrl(c))
                || (anexoF === 'falta' && !anexoUrl(c));
            const matchAssinado = !assinadoF || (assinadoF === 'Sim' ? c.assinado === 'Sim' : c.assinado !== 'Sim');
            const matchPausado = !pausadoF || c.pausado === pausadoF;
            return matchSearch && matchCidade && matchVendor && matchSituacao && matchAnexo && matchAssinado && matchPausado;
        });

        const container = document.getElementById('contratos-list-container');
        if (!container) return;

        if (normalized.length === 0) {
            container.innerHTML = `<div class="empty-state">
                <span class="empty-state-icon">📑</span>
                <p>Nenhum contrato cadastrado ainda.</p>
                <button type="button" class="primary-btn" id="btn-new-contrato2" ${state.canCreateProposalFunil ? '' : 'disabled title="Peça ao administrador para liberar a criação de contratos."'}>+ Novo Contrato</button>
            </div>`;
            document.getElementById('btn-new-contrato2')?.addEventListener('click', () => navigateTo('contrato-new'));
            return;
        }

        if (filtered.length === 0) {
            container.innerHTML = `<div class="empty-state"><span class="empty-state-icon">🔍</span><p>Nenhum contrato para os filtros selecionados.</p></div>`;
            return;
        }

        const sorted = [...filtered].sort((a, b) => (a.diasRestantes ?? 999999) - (b.diasRestantes ?? 999999));
        const qe = qeActive();

        // Mesmo visual do modo normal (alert-card pros vencidos, card simples
        // pros em dia) também na Edição rápida — antes essa lista usava o
        // card antigo (.proposal-card, fundo creme), destoando do resto da
        // tela já redesenhada.
        const anexoWarn = (c) => !anexoUrl(c) ? ' · falta anexar contrato' : '';
        const isQeSelected = (c) => qe && String(c.id) === String(qeSelectedId);
        // showPauseBtn só true na listagem normal (fora da Edição rápida) —
        // em modo qe o toggle já fica no painel, ao lado de Salvar; duplicar
        // aqui também seria clutter sem motivo. O ícone fica FORA do botão
        // do card (irmão, não filho) — mesmo esquema do ícone de Funil nos
        // cards de Visita (.visit-card-wrap/.visit-card-actions): um botão
        // dentro de outro botão quebra o layout (o navegador fecha o botão
        // de fora cedo demais e o de dentro "vaza" pra fora do card).
        const alertCardHtml = (c, { showPauseBtn = false } = {}) => `
            <div class="ct-card-wrap${showPauseBtn ? ' has-actions' : ''}">
                <button type="button" class="alert-card${c.pausado === 'Sim' ? '' : ' critical'}${isQeSelected(c) ? ' qe-selected' : ''}" data-contrato-id="${escapeHtml(c.id)}" style="width:100%;text-align:left;cursor:pointer">
                    <div class="title">${escapeHtml((c.cliente || 'Cliente não informado') + (c.unidade ? ' — ' + c.unidade : ''))}</div>
                    <div class="sub">${escapeHtml([c.vendedor, c.cidade, c.fim ? 'Fim: ' + c.fim : ''].filter(Boolean).join(' · '))}</div>
                    <div class="warn">${c.pausado === 'Sim' ? '⏸️ Pausado — em análise' : `⚠ Vencido há ${Math.abs(c.diasRestantes)} dia(s)`}${anexoWarn(c)}</div>
                </button>
                ${showPauseBtn ? `<div class="ct-card-actions"><button type="button" class="ct-pause-btn${c.pausado === 'Sim' ? ' is-paused' : ''}" data-contrato-pausar="${escapeHtml(c.id)}" title="${c.pausado === 'Sim' ? 'Retomar cobrança de vencimento' : 'Pausar cobrança de vencimento'}" aria-label="${c.pausado === 'Sim' ? 'Retomar' : 'Pausar'}">${c.pausado === 'Sim' ? fieldIconSvg('play') : fieldIconSvg('pause')}</button></div>` : ''}
            </div>`;
        const simpleCardHtml = (c) => `
            <button type="button" class="card${isQeSelected(c) ? ' qe-selected' : ''}" data-contrato-id="${escapeHtml(c.id)}" style="width:100%;text-align:left;cursor:pointer;margin-bottom:0.4rem;display:flex;align-items:center;gap:0.6rem">
                <div class="item-body">
                    <div class="item-top">
                        <span class="item-name">${escapeHtml((c.cliente || 'Cliente não informado') + (c.unidade ? ' — ' + c.unidade : ''))}</span>
                        <span class="status-tag ${c.venceEmBreve ? 'manutencao' : 'pedido'}">${situacaoLabel(c)}</span>
                    </div>
                    <div class="item-meta">${escapeHtml(['Fim: ' + (c.fim || '-'), c.vendedor, c.cidade].filter(Boolean).join(' · '))}${!anexoUrl(c) ? ' · ⚠️ falta anexar' : ''}</div>
                </div>
            </button>`;

        if (qe) {
            container.classList.add('qe-layout');
            const cardsHtml = sorted.map((c) => c.vencido ? alertCardHtml(c) : simpleCardHtml(c)).join('');
            container.innerHTML = `<div class="qe-list">${cardsHtml}</div>`
                + `<div class="qe-panel" id="qe-panel"><p class="qe-empty">Escolha um contrato na lista pra editar aqui.</p></div>`;
            if (qeSelectedId && sorted.some((c) => String(c.id) === String(qeSelectedId))) {
                openContratoQuickPanel(qeSelectedId);
            }
        } else {
            container.classList.remove('qe-layout');
            // Redesign: separa Vencidos (card de alerta, borda vermelha) de
            // Em dia (linha simples) — igual à tela de Contratos do mockup —
            // em vez de uma lista só ordenada por dias restantes.
            const vencidos = sorted.filter((c) => c.vencido);
            const emDia = sorted.filter((c) => !c.vencido);
            // Sub-agrupa por vendedor dentro de Vencidos/Em dia — só quando
            // tem mais de um vendedor na lista (já filtrada pra "Todos"),
            // senão vira um cabeçalho repetindo o nome de todo mundo igual.
            const porVendedor = (list, cardFn) => {
                const nomes = Array.from(new Set(list.map((c) => c.vendedor || 'Sem vendedor'))).sort();
                if (nomes.length <= 1) return list.map(cardFn).join('');
                return nomes.map((nome) => `
                    <p class="section-label ct-vendor-sublabel">${escapeHtml(nome)}</p>
                    ${list.filter((c) => (c.vendedor || 'Sem vendedor') === nome).map(cardFn).join('')}
                `).join('');
            };
            container.innerHTML = `
                ${vencidos.length ? `<p class="section-label">Vencidos</p>${porVendedor(vencidos, (c) => alertCardHtml(c, { showPauseBtn: true }))}` : ''}
                ${emDia.length ? `<p class="section-label">Em dia</p>${porVendedor(emDia, simpleCardHtml)}` : ''}
            `;
        }

        container.querySelectorAll('[data-contrato-id]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (qeActive()) {
                    qeSelectedId = btn.dataset.contratoId;
                    container.querySelectorAll('.proposal-card').forEach((el) => el.classList.toggle('qe-selected', el === btn));
                    openContratoQuickPanel(qeSelectedId);
                } else {
                    navigateTo('contrato-detail', { id: btn.dataset.contratoId });
                }
            });
        });
        // Pausar/retomar direto na listagem (fora da Edição rápida) — sem
        // precisar abrir o contrato pra isso.
        container.querySelectorAll('[data-contrato-pausar]').forEach((btn) => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const id = btn.dataset.contratoPausar;
                const item = normalized.find((x) => String(x.id) === String(id));
                if (!item) return;
                const novoPausado = item.pausado === 'Sim' ? 'Nao' : 'Sim';
                setSaving(true, btn, '');
                try {
                    const r = await attemptOrQueue('updateContrato', { id, pausado: novoPausado, user: state.currentUser }, { entity: 'contratos', tempId: String(id) });
                    if (r && (r.status === 'success' || r.status === 'queued')) {
                        saveCache('contratos', null);
                        item.pausado = novoPausado;
                        const idx = (state.contratos || []).findIndex((x) => String(x.id || x.Id) === String(id));
                        if (idx >= 0) state.contratos[idx] = r.contrato || { ...state.contratos[idx], pausado: novoPausado, Pausado: novoPausado };
                        showToast(novoPausado === 'Sim' ? 'Contrato pausado.' : 'Contrato retomado.');
                        renderFiltered();
                    } else {
                        showToast((r && r.message) || 'Não foi possível salvar.', true);
                        setSaving(false, btn);
                    }
                } catch (err) {
                    showToast('Erro ao salvar. Tente de novo.', true);
                    setSaving(false, btn);
                }
            });
        });
        container.querySelectorAll('[data-anexo]').forEach((el) => {
            const open = (e) => { e.stopPropagation(); openExternal(el.dataset.anexo); };
            el.addEventListener('click', open);
            el.addEventListener('mousedown', (e) => e.stopPropagation());
            el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') open(e); });
        });
    };

    // ── Painel de edição rápida: form completo do contrato à direita ──────
    async function openContratoQuickPanel(id) {
        const panel = document.getElementById('qe-panel');
        if (!panel) return;
        const c = normalized.find((x) => String(x.id) === String(id));
        if (!c) { panel.innerHTML = '<p class="qe-empty">Contrato não encontrado.</p>'; return; }
        panel.innerHTML = '<p class="qe-empty">Carregando…</p>';

        const fd = state.formData || (await ensureFormData().then((r) => r.data).catch(() => null));
        if (String(qeSelectedId) !== String(id) || document.getElementById('qe-panel') !== panel) return;
        const cidades = (fd && fd.cidades) || [];

        panel.innerHTML = `
            <div class="qe-panel-inner">
            <form id="qe-ct-form" class="form-layout">
                <div class="qe-panel-header">
                    <div>
                        <strong class="qe-panel-title">${escapeHtml(c.cliente || 'Cliente')}</strong>
                        <p class="helper-text" style="margin:0.15rem 0 0;text-align:left">${escapeHtml([c.cidade, c.vendedor].filter(Boolean).join(' · '))}</p>
                    </div>
                    <div class="qe-panel-header-actions">
                        <button type="button" class="mini-button" id="qe-ct-pausar" title="Enquanto pausado, não cobra o vendedor sobre vencimento desse contrato">${c.pausado === 'Sim' ? fieldIconSvg('play') + ' Retomar' : fieldIconSvg('pause') + ' Pausar'}</button>
                        <button type="submit" class="primary-button" id="qe-ct-save">Salvar</button>
                    </div>
                </div>
                <div class="form-group full-width">
                    <label for="qe-ct-cliente">Cliente *</label>
                    <input type="text" id="qe-ct-cliente" value="${escapeHtml(c.cliente || '')}" placeholder="Nome do cliente" required>
                </div>
                <div class="form-group">
                    <label for="qe-ct-cidade">Cidade</label>
                    <div class="searchable-select">
                        <input type="text" id="qe-ct-cidade" value="${escapeHtml(c.cidade || '')}" placeholder="Pesquise a cidade" autocomplete="off">
                        <div class="searchable-select-menu" id="qe-ct-cidade-menu"></div>
                    </div>
                </div>
                <div class="form-group">
                    <label for="qe-ct-unidade">Unidade</label>
                    <input type="text" id="qe-ct-unidade" value="${escapeHtml(c.unidade || '')}" placeholder="Ex.: Matriz, Filial Centro">
                </div>
                <div class="form-group">
                    <label for="qe-ct-vendedor">Vendedor</label>
                    <input type="text" id="qe-ct-vendedor" value="${escapeHtml(c.vendedor || '')}" ${isAdmGer ? '' : 'readonly'}>
                </div>
                <div class="form-row-pair full-width">
                    <div class="form-group">
                        <label for="qe-ct-inicio">Início</label>
                        <input type="date" id="qe-ct-inicio" value="${c.inicio ? formatInputDateFromDisplay(c.inicio) : ''}">
                    </div>
                    <div class="form-group">
                        <label for="qe-ct-fim">Fim</label>
                        <input type="date" id="qe-ct-fim" value="${c.fim ? formatInputDateFromDisplay(c.fim) : ''}">
                    </div>
                </div>
                <div class="form-group full-width">
                    <label>Ativo</label>
                    <div class="radio-group">
                        <label class="radio-pill"><input type="radio" name="qe-ct-ativo" value="Sim" ${c.ativo === 'Sim' ? 'checked' : ''}><span>Sim</span></label>
                        <label class="radio-pill"><input type="radio" name="qe-ct-ativo" value="Nao" ${c.ativo !== 'Sim' ? 'checked' : ''}><span>Não</span></label>
                    </div>
                </div>
                <div class="form-group full-width">
                    <label>Assinado</label>
                    <div class="radio-group">
                        <label class="radio-pill"><input type="radio" name="qe-ct-assinado" value="Sim" ${c.assinado === 'Sim' ? 'checked' : ''}><span>Sim</span></label>
                        <label class="radio-pill"><input type="radio" name="qe-ct-assinado" value="Nao" ${c.assinado !== 'Sim' ? 'checked' : ''}><span>Não</span></label>
                    </div>
                </div>
                <div class="form-group full-width">
                    <label>Enviar aviso de vencimento</label>
                    <div class="radio-group">
                        <label class="radio-pill"><input type="radio" name="qe-ct-aviso" value="Sim" ${/^n/i.test(String(c.enviarAviso || 'Sim')) ? '' : 'checked'}><span>Sim</span></label>
                        <label class="radio-pill"><input type="radio" name="qe-ct-aviso" value="Nao" ${/^n/i.test(String(c.enviarAviso || 'Sim')) ? 'checked' : ''}><span>Não</span></label>
                    </div>
                </div>
                <div class="form-group full-width">
                    <label for="qe-ct-obs">Observações</label>
                    <textarea id="qe-ct-obs" rows="3">${escapeHtml(c.obs || '')}</textarea>
                </div>
                <div class="form-group full-width">
                    <label>PDF ou Word do contrato</label>
                    <div style="display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap">
                        <label class="mini-button" for="qe-ct-anexo-file" style="cursor:pointer">📎 Enviar arquivo</label>
                        <input type="file" id="qe-ct-anexo-file" accept="application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden>
                        <span id="qe-ct-anexo-status" class="helper-text">${anexoUrl(c) ? '✅ Anexado' : 'Nenhum anexo ainda'}</span>
                        ${anexoUrl(c) ? '<button type="button" class="mini-button" id="qe-ct-anexo-open">Ver</button>' : ''}
                    </div>
                    <input type="url" id="qe-ct-anexo" value="${escapeHtml(c.anexo || '')}" placeholder="…ou cole aqui um link do Drive" style="margin-top:0.4rem">
                </div>
                <div class="form-group full-width">
                    <label>Outros anexos</label>
                    <div id="qe-ct-anexos-list"></div>
                    <label class="mini-button" for="qe-ct-anexos-file" style="cursor:pointer;margin-top:0.4rem;display:inline-block">📎 Adicionar anexo</label>
                    <input type="file" id="qe-ct-anexos-file" accept="application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" multiple hidden>
                    <p class="helper-text" style="margin-top:0.35rem">Pra aditivos, comprovantes etc. — o contrato principal continua no campo acima.</p>
                </div>
            </form>
            </div>`;

        initializeSearchableInput({ input: document.getElementById('qe-ct-cidade'), menu: document.getElementById('qe-ct-cidade-menu'), items: cidades, allowFreeText: true });

        // Toggle instantâneo, fora do form de Salvar — não espera a pessoa
        // preencher/revisar o resto pra parar de cobrar o vendedor.
        document.getElementById('qe-ct-pausar')?.addEventListener('click', async () => {
            const btn = document.getElementById('qe-ct-pausar');
            const novoPausado = c.pausado === 'Sim' ? 'Nao' : 'Sim';
            setSaving(true, btn, '');
            try {
                const r = await attemptOrQueue('updateContrato', { id: c.id, pausado: novoPausado, user: state.currentUser }, { entity: 'contratos', tempId: String(c.id) });
                if (r && (r.status === 'success' || r.status === 'queued')) {
                    saveCache('contratos', null);
                    c.pausado = novoPausado;
                    const idx = (state.contratos || []).findIndex((x) => String(x.id || x.Id) === String(c.id));
                    if (idx >= 0) state.contratos[idx] = r.contrato || { ...state.contratos[idx], pausado: novoPausado, Pausado: novoPausado };
                    showToast(novoPausado === 'Sim' ? 'Contrato pausado.' : 'Contrato retomado.');
                    renderFiltered();
                } else {
                    showToast((r && r.message) || 'Não foi possível salvar.', true);
                    setSaving(false, btn);
                }
            } catch (e) {
                showToast('Erro ao salvar. Tente de novo.', true);
                setSaving(false, btn);
            }
        });

        const anexoInput = document.getElementById('qe-ct-anexo');
        const anexoStatus = document.getElementById('qe-ct-anexo-status');
        document.getElementById('qe-ct-anexo-open')?.addEventListener('click', () => {
            if (anexoInput.value.trim()) openExternal(anexoInput.value.trim());
        });
        document.getElementById('qe-ct-anexo-file').addEventListener('change', async (ev) => {
            const file = ev.target.files && ev.target.files[0];
            ev.target.value = '';
            if (!file) return;
            if (!/^(application\/pdf|application\/msword|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document)$/.test(file.type)) { showToast('Selecione um arquivo PDF ou Word.', true); return; }
            if (file.size > 4 * 1024 * 1024) { showToast('Arquivo muito grande (máx. ~4 MB).', true); return; }
            anexoStatus.textContent = 'Enviando...';
            try {
                const dataUrl = await new Promise((resolve, reject) => {
                    const fr = new FileReader();
                    fr.onload = () => resolve(fr.result);
                    fr.onerror = () => reject(new Error('Falha ao ler o arquivo.'));
                    fr.readAsDataURL(file);
                });
                const r = await callAPI('uploadContratoPdf', { pdf: dataUrl, cliente: document.getElementById('qe-ct-cliente').value.trim(), user: state.currentUser });
                if (r && r.status === 'success' && r.anexo) { anexoInput.value = r.anexo; anexoStatus.textContent = '✅ Anexado'; }
                else { anexoStatus.textContent = 'Nenhum anexo ainda'; showToast((r && r.message) || 'Não foi possível enviar o arquivo.', true); }
            } catch (e) { anexoStatus.textContent = 'Nenhum anexo ainda'; showToast(e.message || 'Falha ao enviar o arquivo.', true); }
        });

        const qeAnexosList = Array.isArray(c.anexos) ? c.anexos.slice() : [];
        const qeAnexosWrap = document.getElementById('qe-ct-anexos-list');
        const renderQeAnexos = () => renderAnexosBlock(qeAnexosWrap, qeAnexosList, {
            onRemove: (i) => { qeAnexosList.splice(i, 1); renderQeAnexos(); }
        });
        renderQeAnexos();
        document.getElementById('qe-ct-anexos-file').addEventListener('change', async (ev) => {
            const files = Array.from(ev.target.files || []);
            ev.target.value = '';
            await uploadContratoAnexos(files, {
                cliente: document.getElementById('qe-ct-cliente').value.trim(),
                onEach: (item) => { qeAnexosList.push(item); renderQeAnexos(); }
            });
        });

        document.getElementById('qe-ct-form').addEventListener('submit', async (ev) => {
            ev.preventDefault();
            const btn = document.getElementById('qe-ct-save');
            const payload = {
                id: c.id,
                cliente: document.getElementById('qe-ct-cliente').value.trim(),
                cidade: document.getElementById('qe-ct-cidade').value.trim(),
                unidade: document.getElementById('qe-ct-unidade').value.trim(),
                vendedor: document.getElementById('qe-ct-vendedor').value.trim(),
                inicio: document.getElementById('qe-ct-inicio').value || '',
                fim: document.getElementById('qe-ct-fim').value || '',
                ativo: document.querySelector('input[name="qe-ct-ativo"]:checked')?.value || 'Sim',
                assinado: document.querySelector('input[name="qe-ct-assinado"]:checked')?.value || 'Nao',
                enviarAviso: document.querySelector('input[name="qe-ct-aviso"]:checked')?.value || 'Sim',
                obs: document.getElementById('qe-ct-obs').value.trim(),
                anexo: document.getElementById('qe-ct-anexo').value.trim(),
                anexos: qeAnexosList,
                user: state.currentUser
            };
            if (!payload.cliente) { showToast('Informe o cliente.', true); return; }
            setSaving(true, btn, 'Salvando...');
            try {
                const r = await attemptOrQueue('updateContrato', payload, { entity: 'contratos', tempId: String(c.id) });
                if (r && (r.status === 'success' || r.status === 'queued')) {
                    saveCache('contratos', null);
                    const idx = (state.contratos || []).findIndex((x) => String(x.id || x.Id) === String(c.id));
                    if (idx >= 0 && r.contrato) state.contratos[idx] = r.contrato;
                    showToast(r.status === 'queued' ? 'Sem conexão — será enviado depois.' : 'Contrato atualizado.');
                    getContratos().then((rr) => {
                        if (rr.status === 'success' && state.currentPage === 'contratos') {
                            state.contratos = rr.contratos || [];
                            fillContratosContent(document.getElementById('main-content'), state.contratos);
                        }
                    });
                } else {
                    showToast((r && r.message) || 'Não foi possível salvar.', true);
                    setSaving(false, btn);
                }
            } catch (e) {
                showToast('Erro ao salvar. Tente de novo.', true);
                setSaving(false, btn);
            }
        });
    }

    wireMultiCheckFilter({ triggerId: 'ct-cidade-trigger', inputId: 'ct-cidade', menuId: 'ct-cidade-menu', options: availableCities });
    if (isAdmGer) {
        wireMultiCheckFilter({ triggerId: 'ct-vendor-trigger', inputId: 'ct-vendor', menuId: 'ct-vendor-menu', options: availableVendors });
    }

    const _ctFilterIds = ['ct-search', 'ct-situacao', 'ct-cidade', 'ct-vendor', 'ct-anexo', 'ct-assinado', 'ct-pausado'];
    const _ctTextFilterIds = new Set(['ct-search']);
    const _debouncedFilter = debounce(renderFiltered, 250);
    _ctFilterIds.forEach((id) => {
        const el = document.getElementById(id);
        const isText = _ctTextFilterIds.has(id);
        el?.addEventListener(isText ? 'input' : 'change', isText ? _debouncedFilter : renderFiltered);
    });

    document.getElementById('ct-filter-clear')?.addEventListener('click', () => {
        _ctFilterIds.forEach((id) => { const el = document.getElementById(id); if (el) { el.value = ''; } });
        syncMultiCheckFilterLabel('ct-cidade-trigger', 'ct-cidade');
        syncMultiCheckFilterLabel('ct-vendor-trigger', 'ct-vendor');
        renderFiltered();
    });

    document.getElementById('btn-new-contrato')?.addEventListener('click', () => navigateTo('contrato-new'));

    document.getElementById('ct-qe-toggle')?.addEventListener('click', (e) => {
        quickEdit = !quickEdit;
        try { localStorage.setItem('contratos_quick_edit', quickEdit ? '1' : '0'); } catch (err) {}
        e.currentTarget.classList.toggle('is-on', quickEdit);
        qeSelectedId = null;
        // Mesmo padrão de Visitas/Propostas/Funil: ao LIGAR esconde
        // busca/filtros (só lista + painel) e rola pro topo — sem isso, a
        // lista+painel só aparecia depois de rolar manualmente pra baixo
        // dos filtros.
        const goingOn = quickEdit;
        document.getElementById('main-content')?.classList.toggle('qe-focus', goingOn);
        renderFiltered();
        requestAnimationFrame(() => {
            document.getElementById('main-content')?.scrollTo({ top: 0, behavior: 'auto' });
            window.scrollTo({ top: 0, behavior: 'auto' });
        });
    });

    renderFiltered();
}


export async function renderContratosPage() {
    ensureStyles('proposals');
    // Edição rápida sempre começa desligada — o usuário liga clicando.
    try { localStorage.removeItem('contratos_quick_edit'); } catch (e) {}
    const mainContent = document.getElementById('main-content');
    const cached = loadCache('contratos');
    if (cached) {
        state.contratos = cached;
        fillContratosContent(mainContent, state.contratos);
        addScrollTop();
        initPullToRefresh(async () => {
            const r = await getContratos();
            if (r.status === 'success' && state.currentPage === 'contratos') {
                state.contratos = r.contratos || [];
                const el = document.getElementById('main-content');
                if (el) { fillContratosContent(el, state.contratos); }
            }
        });
        getContratos().then((r) => {
            if (r.status === 'success' && state.currentPage === 'contratos') {
                state.contratos = r.contratos || [];
                fillContratosContent(document.getElementById('main-content'), state.contratos);
            }
        });
        return;
    }
    mainContent.innerHTML = loadingState('📑', 'Carregando contratos...');
    const result = await getContratos();
    if (result.status !== 'success') {
        mainContent.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Erro ao carregar contratos.')}</p>`;
        return;
    }
    state.contratos = result.contratos || [];
    fillContratosContent(mainContent, state.contratos);
    addScrollTop();
    initPullToRefresh(async () => {
            const r = await getContratos();
            if (r.status === 'success' && state.currentPage === 'contratos') {
                state.contratos = r.contratos || [];
                const el = document.getElementById('main-content');
                if (el) { fillContratosContent(el, state.contratos); }
            }
        });
}


export async function renderContratoDetailPage(id) {
    ensureStyles('proposals');
    const mainContent = document.getElementById('main-content');
    // A lista deixa um botão de "voltar ao topo" pra trás (só o próprio
    // addScrollTop remove o anterior, e essa página não chama de novo).
    document.getElementById('page-scroll-top')?.remove();
    if (!(state.contratos || []).find((c) => String(c.Id || c.id) === String(id))) {
        mainContent.innerHTML = skeletonDetail(9);
    }

    const result = await getContratoById(id);
    if (result.status !== 'success') {
        mainContent.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Contrato não encontrado.')}</p>`;
        return;
    }

    const contrato = normalizeContrato(result.contrato);
    state.currentContrato = contrato;

    mainContent.innerHTML = `
        ${renderBreadcrumb([{ label: 'Contratos', page: 'contratos' }, { label: contrato.cliente || 'Contrato' }])}
        <div class="page-header compact-header">
            <button type="button" id="back-contratos" style="background:none;border:none;color:#64748B;font-size:0.87rem;cursor:pointer;display:flex;align-items:center;gap:0.3rem;padding:0">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="15,18 9,12 15,6"/></svg>
                Voltar
            </button>
            <h2>Detalhes do Contrato</h2>
            <div class="header-actions-group">
                ${contrato.cliente ? `<button type="button" class="mini-button mini-button-icon" id="contrato-c360" aria-label="Cliente 360°" title="Ver histórico completo do cliente">${actionIcon('user')}</button>` : ''}
                <button type="button" class="mini-button" id="edit-contrato">Editar</button>
                <button type="button" class="mini-button" id="toggle-encerrar-contrato">${contrato.encerrado ? 'Reativar' : 'Encerrar'}</button>
                ${anexoUrl(contrato) ? `<button type="button" class="mini-button mini-button-icon mini-button-whatsapp" id="ver-anexo-contrato" aria-label="Ver PDF do contrato" title="Ver PDF do contrato">${actionIcon('file')}</button>` : ''}
                ${state.canDelete ? `<button type="button" class="mini-button mini-button-icon mini-button-danger" id="delete-contrato" aria-label="Apagar" title="Apagar">${actionIcon('trash')}</button>` : ''}
            </div>
        </div>
        ${contrato.encerrado ? `
        <div class="alert-banner alert-banner-ok">
            <span aria-hidden="true" style="flex-shrink:0">✅</span>
            Contrato encerrado — não cobra mais vencimento em lugar nenhum do app.
        </div>` : contrato.pausado === 'Sim' ? `
        <div class="alert-banner">
            <span aria-hidden="true" style="flex-shrink:0">⏸️</span>
            Pausado — em análise pelo admin. Não está cobrando o vendedor sobre vencimento enquanto isso.
        </div>` : contrato.vencido ? `
        <div class="alert-banner">
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#F59E0B" stroke-width="2" stroke-linecap="round" style="flex-shrink:0;margin-top:1px"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
            Este contrato está vencido.
        </div>` : contrato.venceEmBreve ? `
        <div class="alert-banner">
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#F59E0B" stroke-width="2" stroke-linecap="round" style="flex-shrink:0;margin-top:1px"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
            Este contrato vence em ${contrato.diasRestantes} dia(s).
        </div>` : ''}
        <div class="card detail-card">
            ${renderDetailRow('ID', contrato.id)}
            ${renderDetailRow('Cliente', contrato.cliente)}
            ${renderDetailRow('Vendedor', contrato.vendedor)}
            ${renderDetailRow('Cidade', contrato.cidade)}
            ${renderDetailRow('Unidade', contrato.unidade)}
            ${renderDetailRow('Ativo', contrato.ativo)}
            ${renderDetailRow('Assinado', contrato.assinado)}
            ${renderDetailRow('Início', contrato.inicio || '-')}
            ${renderDetailRow('Fim', contrato.fim || '-')}
            ${renderDetailRow('Enviar Aviso de vencimento', contrato.enviarAviso)}
            ${renderDetailRow('⏸️ Pausado', contrato.pausado === 'Sim' ? 'Sim' : 'Não')}
            <div class="detail-row">
                <span class="detail-label">PDF do contrato</span>
                <span class="detail-value">
                    ${anexoUrl(contrato)
                        ? '<button type="button" class="mini-button" id="ver-contrato-pdf">📎 Ver contrato</button>'
                        : '<strong class="ct-anexo-missing">⚠️ Falta anexar</strong>'}
                </span>
            </div>
            ${renderDetailRow('Obs', contrato.obs || '-')}
        </div>
        <div class="card detail-card">
            <p class="detail-label" style="margin-bottom:0.5rem">Outros anexos</p>
            <div id="ct-detail-anexos-list"></div>
            <label class="mini-button" for="ct-detail-anexos-file" style="cursor:pointer;margin-top:0.6rem;display:inline-block">📎 Adicionar anexo</label>
            <input type="file" id="ct-detail-anexos-file" accept="application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" multiple hidden>
        </div>
        ${(contrato.renovacoes && contrato.renovacoes.length) ? `
        <div class="card detail-card">
            <p class="detail-label" style="margin-bottom:0.5rem">Histórico de renovações</p>
            <div class="ct-renov-list">
                ${contrato.renovacoes.slice().reverse().map((r) => `
                    <div class="ct-renov-item">
                        <span class="ct-renov-dates">${escapeHtml(r.de)} → ${escapeHtml(r.para)}</span>
                        <span class="ct-renov-meta">${escapeHtml([r.data, r.usuario].filter(Boolean).join(' · '))}</span>
                    </div>`).join('')}
            </div>
        </div>` : ''}
    `;

    document.getElementById('back-contratos').addEventListener('click', () => navigateTo('contratos'));
    document.getElementById('contrato-c360')?.addEventListener('click', () => navigateTo('cliente-360', { cliente: contrato.cliente }));
    document.getElementById('edit-contrato').addEventListener('click', () => navigateTo('contrato-edit', { contrato }));
    document.getElementById('toggle-encerrar-contrato')?.addEventListener('click', async (event) => {
        const vaiEncerrar = !contrato.encerrado;
        const msg = vaiEncerrar
            ? `Encerrar o contrato de "${contrato.cliente || 'cliente'}"? Ele para de cobrar vencimento em qualquer lugar do app (lista, dashboard e aviso por WhatsApp).`
            : `Reativar o contrato de "${contrato.cliente || 'cliente'}"? Ele volta a contar o vencimento normalmente.`;
        if (!confirm(msg)) return;
        const btn = event.currentTarget;
        setSaving(true, btn, vaiEncerrar ? 'Encerrando...' : 'Reativando...');
        const novoAtivo = vaiEncerrar ? 'Nao' : 'Sim';
        const r = await attemptOrQueue('updateContrato', { id: contrato.id, ativo: novoAtivo, user: state.currentUser }, { entity: 'contratos', tempId: String(contrato.id) }).catch(() => null);
        if (r && (r.status === 'success' || r.status === 'queued')) {
            saveCache('contratos', null);
            const idx = (state.contratos || []).findIndex((x) => String(x.id || x.Id) === String(contrato.id));
            if (idx >= 0) state.contratos[idx] = r.contrato || { ...state.contratos[idx], ativo: novoAtivo, Ativo: novoAtivo };
            showToast(vaiEncerrar ? 'Contrato encerrado.' : 'Contrato reativado.');
            renderContratoDetailPage(contrato.id);
        } else {
            showToast((r && r.message) || 'Não foi possível atualizar o contrato.', true);
            setSaving(false, btn);
        }
    });
    document.getElementById('ver-anexo-contrato')?.addEventListener('click', () => openExternal(anexoUrl(contrato)));
    document.getElementById('ver-contrato-pdf')?.addEventListener('click', () => openExternal(anexoUrl(contrato)));

    // Lista de "outros anexos" do detalhe persiste na hora (sem precisar
    // entrar em Editar) — mesmo princípio do toggle Encerrar/Pausar acima.
    const detailAnexosList = Array.isArray(contrato.anexos) ? contrato.anexos.slice() : [];
    const detailAnexosWrap = document.getElementById('ct-detail-anexos-list');
    const persistDetailAnexos = async () => {
        const r = await attemptOrQueue('updateContrato', { id: contrato.id, anexos: detailAnexosList, user: state.currentUser }, { entity: 'contratos', tempId: String(contrato.id) }).catch(() => null);
        if (r && (r.status === 'success' || r.status === 'queued')) {
            saveCache('contratos', null);
            const idx = (state.contratos || []).findIndex((x) => String(x.id || x.Id) === String(contrato.id));
            if (idx >= 0) state.contratos[idx] = r.contrato || { ...state.contratos[idx], anexos: detailAnexosList };
        } else {
            showToast((r && r.message) || 'Não foi possível salvar o anexo.', true);
        }
    };
    const renderDetailAnexos = () => renderAnexosBlock(detailAnexosWrap, detailAnexosList, {
        onRemove: async (i) => { detailAnexosList.splice(i, 1); renderDetailAnexos(); await persistDetailAnexos(); }
    });
    renderDetailAnexos();
    document.getElementById('ct-detail-anexos-file').addEventListener('change', async (ev) => {
        const files = Array.from(ev.target.files || []);
        ev.target.value = '';
        await uploadContratoAnexos(files, {
            cliente: contrato.cliente,
            onEach: async (item) => { detailAnexosList.push(item); renderDetailAnexos(); await persistDetailAnexos(); }
        });
    });
    document.getElementById('delete-contrato')?.addEventListener('click', async (event) => {
        if (!confirm(`Apagar o contrato de "${contrato.cliente || 'cliente'}"? Essa ação não pode ser desfeita.`)) return;
        const btn = event.currentTarget;
        setSaving(true, btn, 'Apagando...');
        const result = await callAPI('deleteContrato', { id: contrato.id, user: state.currentUser });
        if (result && result.status === 'success') {
            state.contratos = (state.contratos || []).filter((c) => String(c.id) !== String(contrato.id));
            saveCache('contratos', state.contratos);
            showToast('Contrato apagado.');
            navigateTo('contratos');
        } else {
            showToast((result && result.message) || 'Não foi possível apagar o contrato.', true);
            setSaving(false, btn);
        }
    });
}


export async function renderContratoFormPage(contrato) {
    ensureStyles('proposals');
    const isEdit = !!contrato;
    const normalized = normalizeContrato(contrato || {});
    const isAdmGer = isAdminOrGerenteUser();
    const mainContent = document.getElementById('main-content');

    mainContent.innerHTML = `
        <div class="page-header compact-header">
            <button type="button" class="mini-button" id="back-contrato-form">Voltar</button>
            <h2>${isEdit ? 'Editar Contrato' : 'Novo Contrato'}</h2>
            <span></span>
        </div>
        <div class="card form-card" style="position:relative;min-height:120px" id="contrato-form-wrapper">
            <div class="form-loading-overlay">
                <div class="form-loading-spinner"></div>
                <span>Carregando formulário...</span>
            </div>
        </div>
    `;
    document.getElementById('back-contrato-form').addEventListener('click', () => navigateTo(isEdit ? 'contrato-detail' : 'contratos', { id: normalized.id }));

    const fdResult = await ensureFormData();
    const cidades = (fdResult.data && fdResult.data.cidades) || [];
    const clientes = (fdResult.data && fdResult.data.clientes) || [];

    const wrapper = document.getElementById('contrato-form-wrapper');
    wrapper.innerHTML = `
        <form id="contrato-form" class="form-layout">
            <div class="form-group full-width">
                <label for="ctf-cliente">Cliente *</label>
                <div class="searchable-select">
                    <input type="text" id="ctf-cliente" value="${escapeHtml(normalized.cliente)}" placeholder="Busque ou digite o cliente" autocomplete="off" required>
                    <div class="searchable-select-menu" id="ctf-cliente-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="ctf-cidade">Cidade</label>
                <div class="searchable-select">
                    <input type="text" id="ctf-cidade" value="${escapeHtml(normalized.cidade)}" placeholder="Pesquise a cidade" autocomplete="off">
                    <div class="searchable-select-menu" id="ctf-cidade-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="ctf-unidade">Unidade</label>
                <input type="text" id="ctf-unidade" value="${escapeHtml(normalized.unidade || '')}" placeholder="Ex.: Matriz, Filial Centro">
            </div>
            <div class="form-group">
                <label for="ctf-vendedor">Vendedor</label>
                <input type="text" id="ctf-vendedor" value="${escapeHtml(normalized.vendedor || state.currentUser.name)}" ${isAdmGer ? '' : 'readonly'}>
            </div>
            <div class="form-row-pair full-width">
                <div class="form-group">
                    <label for="ctf-inicio">Início</label>
                    <input type="date" id="ctf-inicio" value="${normalized.inicio ? formatInputDateFromDisplay(normalized.inicio) : ''}">
                </div>
                <div class="form-group">
                    <label for="ctf-fim">Fim</label>
                    <input type="date" id="ctf-fim" value="${normalized.fim ? formatInputDateFromDisplay(normalized.fim) : ''}">
                </div>
            </div>
            <div class="form-group full-width">
                <label>Assinado</label>
                <div class="radio-group">
                    <label class="radio-pill"><input type="radio" name="ctf-assinado" value="Sim" ${normalized.assinado === 'Sim' ? 'checked' : ''}><span>Sim</span></label>
                    <label class="radio-pill"><input type="radio" name="ctf-assinado" value="Nao" ${normalized.assinado !== 'Sim' ? 'checked' : ''}><span>Não</span></label>
                </div>
            </div>
            ${isEdit ? `
            <div class="form-group full-width">
                <label>Ativo</label>
                <div class="radio-group">
                    <label class="radio-pill"><input type="radio" name="ctf-ativo" value="Sim" ${normalized.ativo === 'Sim' ? 'checked' : ''}><span>Sim</span></label>
                    <label class="radio-pill"><input type="radio" name="ctf-ativo" value="Nao" ${normalized.ativo !== 'Sim' ? 'checked' : ''}><span>Não</span></label>
                </div>
            </div>` : ''}
            <div class="form-group full-width">
                <label>Enviar aviso de vencimento</label>
                <div class="radio-group">
                    <label class="radio-pill"><input type="radio" name="ctf-aviso" value="Sim" ${normalized.enviarAviso !== 'Nao' ? 'checked' : ''}><span>Sim</span></label>
                    <label class="radio-pill"><input type="radio" name="ctf-aviso" value="Nao" ${normalized.enviarAviso === 'Nao' ? 'checked' : ''}><span>Não</span></label>
                </div>
            </div>
            <div class="form-group full-width">
                <label>⏸️ Pausado</label>
                <div class="radio-group">
                    <label class="radio-pill"><input type="radio" name="ctf-pausado" value="Sim" ${normalized.pausado === 'Sim' ? 'checked' : ''}><span>Sim</span></label>
                    <label class="radio-pill"><input type="radio" name="ctf-pausado" value="Nao" ${normalized.pausado !== 'Sim' ? 'checked' : ''}><span>Não</span></label>
                </div>
                <p class="field-helper-text">Enquanto pausado, não cobra o vendedor sobre vencimento desse contrato — use enquanto estiver revisando/completando o cadastro.</p>
            </div>
            <div class="form-group full-width">
                <label for="ctf-obs">Observações</label>
                <textarea id="ctf-obs" rows="4">${escapeHtml(normalized.obs || '')}</textarea>
            </div>
            <div class="form-group full-width">
                <label for="ctf-anexo">PDF ou Word do contrato</label>
                <div class="ctf-anexo-row" style="display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap">
                    <label class="mini-button ctf-anexo-upload" for="ctf-anexo-file" style="cursor:pointer">📎 Enviar arquivo</label>
                    <input type="file" id="ctf-anexo-file" accept="application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden>
                    <span id="ctf-anexo-status" class="helper-text">${anexoUrl(normalized) ? '✅ Anexado' : 'Nenhum anexo ainda'}</span>
                    ${anexoUrl(normalized) ? '<button type="button" class="mini-button" id="ctf-anexo-open">Ver</button>' : ''}
                </div>
                <input type="url" id="ctf-anexo" value="${escapeHtml(normalized.anexo || '')}" placeholder="…ou cole aqui um link do Drive" style="margin-top:0.4rem">
                <p class="helper-text" style="margin-top:0.35rem">O PDF vai pra pasta "Contratos App" no Drive e pode ser consultado pelo app.</p>
            </div>
            <div class="form-group full-width">
                <label>Outros anexos</label>
                <div id="ctf-anexos-list"></div>
                <label class="mini-button" for="ctf-anexos-file" style="cursor:pointer;margin-top:0.4rem;display:inline-block">📎 Adicionar anexo</label>
                <input type="file" id="ctf-anexos-file" accept="application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" multiple hidden>
                <p class="helper-text" style="margin-top:0.35rem">Pra aditivos, comprovantes etc. — o contrato principal continua no campo acima.</p>
            </div>
            <div class="form-actions full-width">
                <button type="button" class="secondary-button" id="cancel-contrato-form">Cancelar</button>
                <button type="submit" id="save-contrato-form">${isEdit ? 'Salvar Alterações' : 'Salvar Contrato'}</button>
            </div>
        </form>
    `;

    initializeSearchableInput({ input: document.getElementById('ctf-cidade'), menu: document.getElementById('ctf-cidade-menu'), items: cidades });
    // Escolher um cliente já cadastrado preenche a cidade sozinho —
    // allowFreeText porque o contrato também vale pra quem ainda não tem
    // cadastro. Busca considera o Nome Fantasia; o campo grava o nome que
    // fica no contrato (fantasia quando existir, senão o nome oficial).
    initializeSearchableInput({
        input: document.getElementById('ctf-cliente'),
        menu: document.getElementById('ctf-cliente-menu'),
        items: clientes.map((c) => clienteSearchItem(c)),
        allowFreeText: true,
        onSelect: (value) => {
            const match = findClienteByNome(clientes, value);
            if (match && match.cidade && !document.getElementById('ctf-cidade').value) {
                document.getElementById('ctf-cidade').value = match.cidade;
            }
        }
    });
    document.getElementById('cancel-contrato-form').addEventListener('click', () => navigateTo(isEdit ? 'contrato-detail' : 'contratos', { id: normalized.id }));

    // Upload do PDF pro Drive (pasta "Contratos App") — preenche o campo anexo.
    const anexoFile = document.getElementById('ctf-anexo-file');
    const anexoInput = document.getElementById('ctf-anexo');
    const anexoStatus = document.getElementById('ctf-anexo-status');
    document.getElementById('ctf-anexo-open')?.addEventListener('click', () => {
        if (anexoInput.value.trim()) openExternal(anexoInput.value.trim());
    });
    anexoFile?.addEventListener('change', async () => {
        const file = anexoFile.files && anexoFile.files[0];
        anexoFile.value = '';
        if (!file) return;
        if (!/^(application\/pdf|application\/msword|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document)$/.test(file.type)) { showToast('Selecione um arquivo PDF ou Word.', true); return; }
        if (file.size > 4 * 1024 * 1024) { showToast('Arquivo muito grande (máx. ~4 MB). Comprima o arquivo e tente de novo.', true); return; }
        anexoStatus.textContent = 'Enviando...';
        try {
            const dataUrl = await new Promise((resolve, reject) => {
                const fr = new FileReader();
                fr.onload = () => resolve(fr.result);
                fr.onerror = () => reject(new Error('Falha ao ler o arquivo.'));
                fr.readAsDataURL(file);
            });
            const r = await callAPI('uploadContratoPdf', {
                pdf: dataUrl,
                cliente: document.getElementById('ctf-cliente').value.trim(),
                user: state.currentUser
            });
            if (r && r.status === 'success' && r.anexo) {
                anexoInput.value = r.anexo;
                anexoStatus.textContent = '✅ Anexado';
            } else {
                anexoStatus.textContent = 'Nenhum anexo ainda';
                showToast((r && r.message) || 'Não foi possível enviar o arquivo.', true);
            }
        } catch (e) {
            anexoStatus.textContent = 'Nenhum anexo ainda';
            showToast(e.message || 'Falha ao enviar o arquivo.', true);
        }
    });

    const ctfAnexosList = Array.isArray(normalized.anexos) ? normalized.anexos.slice() : [];
    const ctfAnexosWrap = document.getElementById('ctf-anexos-list');
    const renderCtfAnexos = () => renderAnexosBlock(ctfAnexosWrap, ctfAnexosList, {
        onRemove: (i) => { ctfAnexosList.splice(i, 1); renderCtfAnexos(); }
    });
    renderCtfAnexos();
    document.getElementById('ctf-anexos-file').addEventListener('change', async (ev) => {
        const files = Array.from(ev.target.files || []);
        ev.target.value = '';
        await uploadContratoAnexos(files, {
            cliente: document.getElementById('ctf-cliente').value.trim(),
            onEach: (item) => { ctfAnexosList.push(item); renderCtfAnexos(); }
        });
    });

    document.getElementById('contrato-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const btn = document.getElementById('save-contrato-form');
        setSaving(true, btn, 'Salvando...');

        const payload = {
            cliente: document.getElementById('ctf-cliente').value.trim(),
            cidade: document.getElementById('ctf-cidade').value.trim(),
            unidade: document.getElementById('ctf-unidade').value.trim(),
            vendedor: document.getElementById('ctf-vendedor').value.trim(),
            inicio: document.getElementById('ctf-inicio').value || '',
            fim: document.getElementById('ctf-fim').value || '',
            assinado: document.querySelector('input[name="ctf-assinado"]:checked')?.value || 'Nao',
            enviarAviso: document.querySelector('input[name="ctf-aviso"]:checked')?.value || 'Sim',
            pausado: document.querySelector('input[name="ctf-pausado"]:checked')?.value || 'Nao',
            obs: document.getElementById('ctf-obs').value.trim(),
            anexo: document.getElementById('ctf-anexo').value.trim(),
            anexos: ctfAnexosList,
            user: state.currentUser
        };
        if (isEdit) {
            payload.id = normalized.id;
            payload.ativo = document.querySelector('input[name="ctf-ativo"]:checked')?.value || 'Sim';
        }

        try {
            const result = await attemptOrQueue(isEdit ? 'updateContrato' : 'createContrato', payload,
                { entity: 'contratos', tempId: String(payload.id || Date.now()) });
            if (result && result.status === 'success') {
                saveCache('contratos', null);
                state.contratos = [];
                showToast(isEdit ? 'Contrato atualizado.' : 'Contrato criado com sucesso.');
                navigateTo('contrato-detail', { id: result.contrato.id });
            } else if (result && result.status === 'queued') {
                saveCache('contratos', null);
                state.contratos = [];
                showToast('Sem conexão — o contrato foi salvo no aparelho e será enviado quando a conexão voltar.');
                navigateTo('contratos');
            } else {
                showToast((result && result.message) || 'Erro ao salvar contrato.', true);
                setSaving(false, btn);
            }
        } catch (error) {
            showToast('Erro ao salvar contrato. Tente novamente.', true);
            setSaving(false, btn);
        }
    });
}


export async function renderContratoCreatePage() {
    await renderContratoFormPage(null);
}


export async function getContratos() {
    try {
        const r = await callAPI('getContratos', { user: state.currentUser });
        if (r.status === 'success') { saveCache('contratos', r.contratos || []); }
        return r;
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}


export async function getContratoById(id) {
    try {
        return await callAPI('getContratoById', { id, user: state.currentUser });
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}
