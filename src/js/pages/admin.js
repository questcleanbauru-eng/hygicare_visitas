import { confirmar } from '../utils/detailLayout.js';
import { state, navigateTo, navegacaoAtiva } from '../app.js';
import { callAPI, saveCache, loadCache, ensureFormData, clearFormDataCache } from '../api.js';
import { escapeHtml, titleCase, getInitials, profileClass, clienteSearchItem, fieldIconSvg } from '../utils/format.js';
import { showToast, loadingState, renderSimpleOptions, showRefreshIndicator, hideRefreshIndicator, setSaving, initializeSearchableInput, inlineLoading } from '../utils/dom.js';
import { ensureStyles } from '../utils/ui.js';

let activeAdminTab = 'users';

// WhatsApp guardado só com números (com ou sem o 55 na frente) → "(14) 99999-8888".
function mascaraWhatsapp(raw) {
    let d = String(raw || '').replace(/\D/g, '');
    if (d.startsWith('55') && d.length > 11) d = d.slice(2);
    if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
    if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
    return String(raw || '').trim();
}

// A API do Sheets pode devolver "TRUE" (maiúsculo) em vez do "true" que o
// app grava, quando a célula vira um tipo booleano de verdade na planilha
// (ex.: editada direto no Sheets) — comparação exata `=== 'true'` sem isso
// mostra o checkbox desmarcado mesmo com o toggle "ligado" na planilha.
function isConfigOn(value) {
    return String(value ?? '').trim().toLowerCase() === 'true';
}

// Override individual das 3 permissões que até aqui só existiam como chave
// global (Configurações > "Apagar registros de outros"/"Criar proposta e
// funil"/"Acesso ao Radar") — vazio = "Padrão" (usa a config global), só
// preenche quando esse usuário específico precisa fugir da regra geral.
function renderPermFieldsHtml(perms) {
    const opt = (current) => renderSimpleOptions(['Padrão', 'Sim', 'Não'], current === 'Sim' ? 'Sim' : current === 'Nao' ? 'Não' : 'Padrão');
    return `
        <div class="uif-field">
            <label>Apagar registros</label>
            <select class="uif-perm-delete">${opt(perms.permDelete)}</select>
        </div>
        <div class="uif-field">
            <label>Criar proposta/funil</label>
            <select class="uif-perm-criar">${opt(perms.permCriarPropostaFunil)}</select>
        </div>
        <div class="uif-field">
            <label>Acesso ao Radar</label>
            <select class="uif-perm-radar">${opt(perms.permAcessoRadar)}</select>
        </div>
        <div class="uif-field">
            <label>Ver visitas de todos</label>
            <select class="uif-perm-vistodas">${opt(perms.permVerTodasVisitas)}</select>
        </div>
        <div class="uif-field">
            <label>Lançar despesas na visita</label>
            <select class="uif-perm-despesas">${opt(perms.permDespesas)}</select>
        </div>
        <div class="uif-field">
            <label>Relatório especial (Carta de Visita)</label>
            <select class="uif-perm-rel-especial">${opt(perms.permRelatorioEspecial)}</select>
        </div>
        <div class="uif-field">
            <label title="Padrão = só o admin">Fotos na visita (até 2)</label>
            <select class="uif-perm-fotos-visita">${opt(perms.permFotosVisita)}</select>
        </div>
        <div class="uif-field">
            <label title="Padrão = só o admin">Lançar várias visitas</label>
            <select class="uif-perm-varias-visitas">${opt(perms.permVariasVisitas)}</select>
        </div>
    `;
}

function readPermFieldsValue(scope) {
    const map = { 'Padrão': '', 'Sim': 'Sim', 'Não': 'Nao' };
    return {
        permDelete: map[scope.querySelector('.uif-perm-delete').value] ?? '',
        permCriarPropostaFunil: map[scope.querySelector('.uif-perm-criar').value] ?? '',
        permAcessoRadar: map[scope.querySelector('.uif-perm-radar').value] ?? '',
        permVerTodasVisitas: map[scope.querySelector('.uif-perm-vistodas').value] ?? '',
        permDespesas: map[scope.querySelector('.uif-perm-despesas').value] ?? '',
        permRelatorioEspecial: map[scope.querySelector('.uif-perm-rel-especial').value] ?? '',
        permFotosVisita: map[scope.querySelector('.uif-perm-fotos-visita').value] ?? '',
        permVariasVisitas: map[scope.querySelector('.uif-perm-varias-visitas')?.value] ?? ''
    };
}

// Telas que o admin pode esconder por usuário — Início nunca some (é a
// home), Radar/Admin já têm seus próprios controles (acima). Checkbox
// marcado = usuário VÊ a tela; internamente guardamos é as DESMARCADAS
// (telasBloqueadas), pra um usuário sem nada configurado continuar vendo
// tudo (mesmo comportamento de sempre).
const TELAS_CONTROLAVEIS = [
    { id: 'visits', label: 'Visitas' },
    { id: 'calendar', label: 'Agenda' },
    { id: 'proposals', label: 'Propostas' },
    { id: 'funil', label: 'Funil' },
    { id: 'contratos', label: 'Contratos' },
    { id: 'manutencao', label: 'Manutenção' },
    { id: 'report', label: 'Relatório' },
    { id: 'lembretes', label: 'Lembretes' }
];

function renderTelasFieldHtml(telasBloqueadas) {
    const bloqueadas = Array.isArray(telasBloqueadas) ? telasBloqueadas : [];
    return `
        <div class="uif-field full-width">
            <label>Telas visíveis pra esse usuário</label>
            <div class="uif-telas-grid">
                ${TELAS_CONTROLAVEIS.map((t) => `
                    <label class="uif-tela-check">
                        <input type="checkbox" class="uif-tela" value="${t.id}" ${bloqueadas.includes(t.id) ? '' : 'checked'}>
                        ${escapeHtml(t.label)}
                    </label>
                `).join('')}
            </div>
        </div>
    `;
}

function readTelasFieldValue(scope) {
    const bloqueadas = TELAS_CONTROLAVEIS
        .map((t) => t.id)
        .filter((id) => !scope.querySelector(`.uif-tela[value="${id}"]`)?.checked);
    return { telasBloqueadas: bloqueadas.join(',') };
}

// Redimensiona pro maior lado ficar em no máx. maxDim antes de virar
// base64 — a logo é salva numa célula do Sheets (limite de 50.000
// caracteres), e um arquivo exportado de um editor de design facilmente
// vem grande demais pra caber sem isso. SVG passa direto sem rasterizar
// (arquivo vetorial já costuma ser pequeno, e rasterizar perderia a
// nitidez em qualquer tamanho de tela).
async function resizeImageToDataUrl(file, maxDim) {
    if (file.type === 'image/svg+xml') {
        return await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
            reader.readAsDataURL(file);
        });
    }
    const rawDataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
        reader.readAsDataURL(file);
    });
    const img = await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Arquivo de imagem inválido.'));
        image.src = rawDataUrl;
    });
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
}

export async function renderAdminPage(options = {}) {
    const _navOk = navegacaoAtiva();
    ensureStyles('admin');
    const mainContent = document.getElementById('main-content');

    if (!state.currentUser || (state.currentUser.profile || '').toLowerCase() !== 'admin') {
        mainContent.innerHTML = `<div class="empty-state"><p>Acesso restrito ao administrador.</p></div>`;
        return;
    }

    const cachedData = loadCache('admin_data');
    const cachedEmail = loadCache('admin_email');

    if (cachedData) {
        state.adminData = cachedData;
        fillAdminContent(mainContent, cachedData, cachedEmail || {});
        showRefreshIndicator();
    } else {
        mainContent.innerHTML = `
            <div class="page-header">
                <div><h2>Admin</h2><p class="page-subtitle">Painel administrativo</p></div>
            </div>
            <div id="admin-skeleton">${loadingState('⚙️', 'Carregando painel administrativo...')}</div>
        `;
    }

    const [result, emailResult] = await Promise.all([getAdminData(), getEmailConfig()]);
    if (cachedData) { hideRefreshIndicator(); }

    if (result.status !== 'success') {
        if (!cachedData && _navOk()) {
            mainContent.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Erro ao carregar a area admin.')}</p>`;
        }
        return;
    }

    state.adminData = result.data;
    saveCache('admin_data', result.data);
    const emailConfig = emailResult.status === 'success' ? emailResult.data : (cachedEmail || {});
    if (emailResult.status === 'success') { saveCache('admin_email', emailResult.data); }

    // editUserEmail só é aplicado aqui (dados frescos), nunca no render com
    // cache acima — senão a reconstrução da tabela logo em seguida dispara
    // o auto-open de novo e abre o modal duplicado.
    if (_navOk() && state.currentPage === 'admin') {
        fillAdminContent(mainContent, result.data, emailConfig, options);
    }
}

function fillAdminContent(mainContent, data, emailConfig, options = {}) {
    const usuariosPerfis = [...new Set(data.users.map((u) => String(u.perfil || u.Perfil || u.profile || '').trim().toLowerCase()).filter(Boolean))].sort();
    const usuariosRegioes = [...new Set(data.users.map((u) => String(u.gerencia || u.Gerencia || '').trim()).filter((g) => g && g !== '-'))].sort((x, y) => x.localeCompare(y, 'pt-BR'));

    mainContent.innerHTML = `
        <div class="admin-hero">
            <div class="admin-hero-icon">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="12" cy="12" r="3"/>
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
                </svg>
            </div>
            <div class="admin-hero-text">
                <h2 class="admin-hero-title">Painel Administrativo</h2>
                <p class="admin-hero-sub">Gerencie usuários, notificações e configurações</p>
            </div>
            <button type="button" class="text-link" id="admin-force-refresh-btn" style="margin-left:auto;align-self:center" title="Use depois de editar a planilha (ex.: Clientes) direto no Google Sheets">🔄 Atualizar dados</button>
        </div>

        <div class="admin-tabs-bar">
            <button type="button" class="admin-tab${activeAdminTab === 'users' ? ' active' : ''}" data-tab="users">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg>
                Usuários <span class="tab-n">${data.users.length}</span>
            </button>
            <button type="button" class="admin-tab${activeAdminTab === 'listas' ? ' active' : ''}" data-tab="listas">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
                Listas
            </button>
            <button type="button" class="admin-tab${activeAdminTab === 'config' ? ' active' : ''}" data-tab="config">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
                Configurações
            </button>
            <button type="button" class="admin-tab${activeAdminTab === 'saude' ? ' active' : ''}" data-tab="saude">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>
                Saúde
            </button>
            <button type="button" class="admin-tab${activeAdminTab === 'importar' ? ' active' : ''}" data-tab="importar">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                Importar
            </button>
        </div>

        <!-- Tab: Usuários -->
        <div class="admin-tab-panel${activeAdminTab === 'users' ? ' active' : ''} card" id="admin-tab-users" style="padding:1rem">
            <div class="au-toolbar">
                <div class="au-toolbar-top">
                    <span class="au-count" id="au-count">${data.users.length} usuário(s)</span>
                    <div class="au-toolbar-btns">
                        <button type="button" class="secondary-button" id="btn-comunicado-geral" style="padding:0.4rem 0.85rem;font-size:0.82rem;width:auto">📢 Comunicado geral</button>
                        <button type="button" class="primary-btn" id="btn-new-user" style="padding:0.4rem 0.85rem;font-size:0.82rem">+ Novo Usuário</button>
                    </div>
                </div>
                <div class="au-filtros">
                    <input type="search" id="au-busca" class="au-busca" placeholder="Buscar por nome, e-mail ou WhatsApp..." autocomplete="off" aria-label="Buscar usuário">
                    ${usuariosPerfis.length > 1 ? `<select id="au-f-perfil" aria-label="Filtrar por cargo"><option value="">Todos os cargos</option>${usuariosPerfis.map((x) => `<option value="${escapeHtml(x)}">${escapeHtml(titleCase(x))}</option>`).join('')}</select>` : ''}
                    ${usuariosRegioes.length > 1 ? `<select id="au-f-regiao" aria-label="Filtrar por região"><option value="">Todas as regiões</option>${usuariosRegioes.map((x) => `<option value="${escapeHtml(x)}">${escapeHtml(x)}</option>`).join('')}</select>` : ''}
                </div>
            </div>
            <div class="admin-user-table-wrap">
                <table class="admin-user-table">
                    <thead><tr>
                        <th>Usuário</th>
                        <th>Cargo</th>
                        <th>Região</th>
                        <th>Último acesso</th>
                        <th>E-mail</th>
                        <th>WhatsApp</th>
                        <th></th>
                    </tr></thead>
                    <tbody>
                        ${data.users.map((user, index) => {
                            const nome = user.nomeVendedor || user.NomeVendedor || user.name || '';
                            const email = user.emailLogin || user.EmailLogin || user.email || '';
                            const perfil = user.perfil || user.Perfil || user.profile || '';
                            const gerenciaReal = String(user.gerencia || user.Gerencia || '').trim();
                            const gerencia = gerenciaReal && gerenciaReal !== '-' ? gerenciaReal : '';
                            const ultimoLogin = user.ultimoLogin || user.UltimoLogin || '';
                            const inativo = user.ativo === false;
                            const pc = profileClass(perfil);
                            const whatsapp = mascaraWhatsapp(user.telefoneWhatsapp || user.TelefoneWhatsapp || '');
                            const busca = [nome, email, perfil, gerencia, String(user.telefoneWhatsapp || user.TelefoneWhatsapp || '')].join(' ').toLowerCase();
                            return `<tr class="admin-user-row row-collapsed${inativo ? ' admin-user-row-inativo' : ''}" data-au-busca="${escapeHtml(busca)}" data-au-perfil="${escapeHtml(String(perfil).trim().toLowerCase())}" data-au-regiao="${escapeHtml(gerencia)}">
                                <td data-label=""><div class="user-avatar-cell">
                                    <div class="user-avatar-initials ${pc}">${escapeHtml(getInitials(nome))}</div>
                                    <div class="au-nome">
                                        <span>${escapeHtml(titleCase(nome))}</span>
                                        <small class="au-nome-sub">${escapeHtml([titleCase(perfil), gerencia].filter(Boolean).join(' · '))}</small>
                                    </div>
                                    ${inativo ? '<span class="admin-inativo-badge">Inativo</span>' : ''}
                                    <button type="button" class="row-toggle-btn" data-row-toggle aria-label="Mostrar detalhes de ${escapeHtml(nome)}" aria-expanded="false">
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                                    </button>
                                </div></td>
                                <td data-label="Cargo"><span class="profile-badge ${pc}">${escapeHtml(titleCase(perfil))}</span></td>
                                <td data-label="Região" class="au-muted">${escapeHtml(gerencia || '—')}</td>
                                <td data-label="Último acesso" class="au-muted">${escapeHtml(ultimoLogin || '—')}</td>
                                <td data-label="E-mail">${email ? `<button type="button" class="au-email email-copy-btn" data-email="${escapeHtml(email)}" title="Toque para copiar">${escapeHtml(email)}</button>` : '<span class="au-muted">—</span>'}</td>
                                <td data-label="WhatsApp" class="${whatsapp ? 'au-muted' : 'au-sem'}">${whatsapp ? escapeHtml(whatsapp) : 'sem número'}</td>
                                <td data-label="Ações" class="au-acoes">
                                    <button type="button" class="admin-icon-btn" data-notify-email="${escapeHtml(email)}" data-notify-nome="${escapeHtml(nome)}" title="Mandar notificação" aria-label="Mandar notificação pra ${escapeHtml(nome)}">🔔</button>
                                    <button type="button" class="admin-icon-btn" data-user-index="${index}" title="Editar" aria-label="Editar usuário ${escapeHtml(nome)}">✏️</button>
                                </td>
                            </tr>`;
                        }).join('')}
                    </tbody>
                </table>
                <p class="helper-text au-vazio" id="au-vazio" hidden>Nenhum usuário com esse filtro.</p>
            </div>
        </div>

        <!-- Tab: Listas de Apoio -->
        <div class="admin-tab-panel${activeAdminTab === 'listas' ? ' active' : ''} card" id="admin-tab-listas" style="padding:1rem">
            <p class="lk-intro">Listas usadas nos formulários. Toque numa lista para ver, buscar e editar.</p>
            <div class="lookup-grid lk-grid">
                ${renderLookupEditor('Cidades', 'cidades', data.lookups.cidades)}
                ${renderLookupEditor('Áreas de Atuação', 'areasAtuacao', data.lookups.areasAtuacao)}
                ${renderLookupEditor('Potenciais do Cliente', 'potenciaisCliente', data.lookups.potenciaisCliente)}
                ${renderLookupEditor('Aplicações', 'aplicacoes', data.lookups.aplicacoes || [])}
                ${renderLookupEditor('Equipamentos', 'equipamentos', data.lookups.equipamentos || [])}
                ${renderLookupEditor('Tipos de Visita', 'tiposVisita', data.lookups.tiposVisita || [])}
                ${renderLookupEditor('Técnicos (Manutenção)', 'tecnicos', data.lookups.tecnicos || [])}
            </div>

            <div class="admin-section adm-extra" style="margin-top:1.25rem">
                <div class="section-title-row"><h3 class="section-title">⭐ Clientes Principais</h3></div>
                <div class="card" style="padding:1rem">
                    <p class="helper-text" style="text-align:left;margin:0 0 0.75rem">Clientes que precisam de Relatório de Manutenção todo mês — o vendedor é avisado quando falta o do mês.</p>
                    <div class="searchable-select" style="margin-bottom:0.9rem">
                        <input type="text" id="cp-add-input" class="form-input" placeholder="Buscar cliente pra adicionar..." autocomplete="off">
                        <div class="searchable-select-menu" id="cp-add-menu"></div>
                    </div>
                    <div id="clientes-principais-content">${inlineLoading()}</div>
                </div>
            </div>

            <div class="admin-section adm-extra" style="margin-top:1.25rem">
                <div class="section-title-row"><h3 class="section-title">🔧 Catálogo de Equipamentos (Comodato)</h3></div>
                <div class="card" style="padding:1rem">
                    <p class="helper-text" style="text-align:left;margin:0 0 0.75rem">Foto + descrição de cada equipamento, usadas no registro do comodato semanal.</p>
                    <button type="button" class="primary-btn" id="catalogo-comodato-novo" style="margin-bottom:0.9rem">+ Novo equipamento</button>
                    <div id="catalogo-comodato-content">${inlineLoading()}</div>
                </div>
            </div>
        </div>

        <!-- Tab: Configurações -->
        <div class="admin-tab-panel${activeAdminTab === 'config' ? ' active' : ''}" id="admin-tab-config">
            <div class="cfg-grid">
                ${cfgCard('📆', 'Período padrão', 'Quanto as listas de visitas, propostas e funil carregam ao abrir.', `
                    <div class="cfg-row">
                        <label for="config-load-dias">Carregar os últimos</label>
                        <select id="config-load-dias" class="cfg-select">
                            <option value="15" ${emailConfig.load_dias === '15' ? 'selected' : ''}>15 dias</option>
                            <option value="30" ${!emailConfig.load_dias || emailConfig.load_dias === '30' ? 'selected' : ''}>30 dias</option>
                            <option value="60" ${emailConfig.load_dias === '60' ? 'selected' : ''}>60 dias</option>
                            <option value="90" ${emailConfig.load_dias === '90' ? 'selected' : ''}>90 dias</option>
                        </select>
                    </div>`, '<button type="button" id="save-load-dias" class="primary-button cfg-save">Salvar</button>')}

                ${cfgCard('📝', 'Nova visita', 'Ligado: o vendedor marca até 3 tipos e vira uma visita por tipo.', `
                    ${cfgToggle('config-visita-multi-tipo', 'Até 3 tipos por visita', isConfigOn(emailConfig.visita_multi_tipo))}`,
                    '<button type="button" id="save-visita-multi-tipo" class="primary-button cfg-save">Salvar</button>')}

                ${cfgCard('📋', 'Resumo diário', 'De manhã, o resumo de ontem por e-mail + notificação. Quem recebe:', `
                    ${cfgToggle('config-resumo-admin', 'Admins', isConfigOn(emailConfig.resumo_diario_admin))}
                    ${cfgToggle('config-resumo-gerente', 'Gerentes', isConfigOn(emailConfig.resumo_diario_gerente))}
                    ${cfgToggle('config-resumo-vendedor', 'Vendedores', isConfigOn(emailConfig.resumo_diario_vendedor))}`,
                    `<button type="button" id="save-resumo-diario" class="primary-button cfg-save">Salvar</button>
                     <button type="button" id="test-resumo-diario" class="secondary-button cfg-btn" title="Manda o resumo de ontem só pra você (e-mail + notificação), sem esperar o horário programado">Testar agora</button>`)}

                ${cfgCard('📅', 'Lembrete de agendamento', 'Aviso por e-mail + notificação para o dono de cada retorno pendente.', `
                    ${cfgToggle('config-lembrete-agendamento', '7 dias antes', isConfigOn(emailConfig.lembrete_agendamento_ativo))}
                    ${cfgToggle('config-lembrete-agendamento-dia', 'No dia do retorno (de manhã)', isConfigOn(emailConfig.lembrete_agendamento_dia_ativo))}
                    <details class="cfg-ferramentas">
                        <summary>Ferramentas de campanhas</summary>
                        <p class="cfg-hint">Rodar uma vez: cria os lembretes das campanhas abertas antigas e fecha os de campanhas já concluídas. Pode repetir sem duplicar.</p>
                        <div class="cfg-ferramentas-btns">
                            <button type="button" id="backfill-agendamentos-campanha" class="secondary-button cfg-btn">🔗 Aplicar às campanhas abertas</button>
                            <button type="button" id="close-agendamentos-campanha-concluida" class="secondary-button cfg-btn">🔒 Fechar das concluídas</button>
                        </div>
                    </details>`,
                    `<button type="button" id="save-lembrete-agendamento" class="primary-button cfg-save">Salvar</button>
                     <button type="button" id="test-lembrete-agendamento" class="secondary-button cfg-btn" title="Manda pra você os agendamentos reais de daqui a 7 dias, sem esperar o horário programado">Testar agora</button>`)}

                ${cfgCard('🗂️', 'Lembrete: Base de Clientes', 'A cada 30 dias, avisa os admins para revisar a Base de Clientes.', `
                    ${cfgToggle('config-lembrete-clientes', 'Ativo', isConfigOn(emailConfig.lembrete_atualizar_clientes_ativo))}`,
                    `<button type="button" id="save-lembrete-clientes" class="primary-button cfg-save">Salvar</button>
                     <button type="button" id="test-lembrete-clientes" class="secondary-button cfg-btn" title="Manda a notificação pra você agora">Testar agora</button>`)}

                ${cfgCard('🔐', 'Permissões', 'Valem para Gerentes e Vendedores. Admin sempre pode tudo (exceto com o Radar desativado).', `
                    ${cfgToggle('config-permitir-apagar', 'Apagar visitas, propostas e funil', isConfigOn(emailConfig.permitir_apagar_outros))}
                    ${cfgToggle('config-permitir-criar', 'Criar Propostas e Funil', isConfigOn(emailConfig.permitir_criar_proposta_funil))}
                    ${cfgToggle('config-permitir-radar', 'Acessar o Radar de Clientes', isConfigOn(emailConfig.permitir_acesso_radar))}
                    ${cfgToggle('config-permitir-editar-manutencao', 'Editar Relatório de Manutenção assinado', isConfigOn(emailConfig.permitir_editar_manutencao_assinada), 'fica pendente de aprovação')}
                    ${cfgToggle('config-desativar-radar', 'Desativar o Radar para todos', isConfigOn(emailConfig.radar_desativado), 'inclusive admin')}`,
                    '<button type="button" id="save-permissoes" class="primary-button cfg-save">Salvar</button>')}

                ${cfgCard('🖼️', 'Logo da empresa', 'Aparece no Relatório de Manutenção. É redimensionada ao enviar.', `
                    <div class="cfg-logo">
                        <div id="logo-empresa-preview" class="cfg-logo-preview">
                            ${emailConfig.logo_empresa ? `<img src="${escapeHtml(emailConfig.logo_empresa)}" alt="Logo atual" style="max-width:100%;max-height:100%;object-fit:contain">` : '<span class="helper-text" style="margin:0;font-size:0.65rem;text-align:center">Sem logo</span>'}
                        </div>
                        <input type="file" id="logo-empresa-input" accept="image/*" class="cfg-file">
                    </div>`,
                    `<button type="button" id="save-logo-empresa" class="primary-button cfg-save" disabled>Enviar logo</button>
                     <button type="button" id="remove-logo-empresa" class="secondary-button cfg-btn" ${emailConfig.logo_empresa ? '' : 'style="display:none"'}>Remover</button>`, { semAviso: true })}

                ${cfgCard('🔧', 'Modo manutenção', 'Ligado: só Admins entram; os demais veem a mensagem abaixo.', `
                    ${cfgToggle('manutencao-ativa', 'Ativar modo manutenção', isConfigOn(emailConfig.manutencao_ativa))}
                    <div class="form-group cfg-campo">
                        <label for="manutencao-mensagem">Mensagem para os usuários</label>
                        <textarea id="manutencao-mensagem" rows="2">${escapeHtml(emailConfig.manutencao_mensagem || '')}</textarea>
                    </div>`,
                    '<button type="button" id="save-manutencao" class="primary-button cfg-save">Salvar</button>')}
            </div>
        </div>

        <!-- Tab: Saúde -->
        <div class="admin-tab-panel${activeAdminTab === 'saude' ? ' active' : ''} card" id="admin-tab-saude" style="padding:1rem">
            <div id="saude-content">${inlineLoading()}</div>
        </div>

        <!-- Tab: Importar (migração) -->
        <div class="admin-tab-panel${activeAdminTab === 'importar' ? ' active' : ''}" id="admin-tab-importar">
            <div class="admin-section">
                <div class="section-title-row"><h3 class="section-title">Importar dados (migração)</h3></div>
                <div class="card" style="padding:1rem;display:flex;flex-direction:column;gap:0.85rem">
                    <p class="helper-text" style="text-align:left;margin:0">
                        Sobe os dados exportados do sistema antigo (CSV ou Excel .xlsx), uma aba por vez.
                        ID já cadastrado é pulado (ou atualizado, na base de clientes) — pode reenviar o
                        mesmo arquivo sem duplicar. Só as colunas que o app usa são importadas.
                    </p>
                    <div class="form-group" style="max-width:280px;margin:0">
                        <label for="import-entidade" style="font-size:0.8rem;color:var(--text-muted-strong)">O que importar</label>
                        <select id="import-entidade">
                            <option value="visitas-ativas">Visitas ativas (BASE)</option>
                            <option value="visitas-prospeccao">Visitas — Prospecção</option>
                            <option value="propostas">Propostas</option>
                            <option value="funil">Funil de vendas</option>
                            <option value="clientes">Base de clientes</option>
                        </select>
                    </div>
                    <input type="file" id="import-file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">
                    <button type="button" id="import-analisar" class="primary-button" style="align-self:flex-start" disabled>Analisar</button>
                    <div id="import-resultado"></div>
                </div>
            </div>
            <div class="admin-section">
                <div class="section-title-row"><h3 class="section-title">Importar anexos de Contratos (base antiga)</h3></div>
                <div class="card" style="padding:1rem;display:flex;flex-direction:column;gap:0.85rem">
                    <p class="helper-text" style="text-align:left;margin:0">
                        Casa os contratos com PDF/Word da base antiga (AppSheet) com os contratos já
                        cadastrados aqui — pelo nome do Cliente (+ Cidade/Data quando tem mais de um
                        contrato igual) — e anexa o arquivo de cada um. Nada é enviado até você conferir
                        e confirmar.
                    </p>
                    <button type="button" id="ctlegacy-conferir" class="primary-button" style="align-self:flex-start">Conferir correspondências</button>
                    <div id="ctlegacy-resultado"></div>
                </div>
            </div>
            <div class="admin-section">
                <div class="section-title-row"><h3 class="section-title">Ocultar CNPJ/CPF na Base de Clientes</h3></div>
                <div class="card" style="padding:1rem;display:flex;flex-direction:column;gap:0.6rem">
                    <p class="helper-text" style="text-align:left;margin:0">
                        A coluna CNPJ/CPF já fica escondida automaticamente a cada importação da Base de
                        Clientes. Se ela já estava preenchida na planilha de ANTES dessa mudança, use o
                        botão abaixo pra esconder agora, sem precisar reimportar o arquivo.
                    </p>
                    <button type="button" id="admin-hide-cnpj-btn" class="mini-button" style="align-self:flex-start">Ocultar coluna agora</button>
                </div>
            </div>
        </div>
    `;

    bindAdminEvents(data);
    if (activeAdminTab === 'saude') { loadSaudeTab(); }
    if (activeAdminTab === 'listas') { loadClientesPrincipaisTab(); loadCatalogoComodatoTab(); }

    // Veio do botão "Cadastrar" do robô de WhatsApp (link com ?editUser=) —
    // abre direto a edição da pessoa certa, sem o admin ter que procurar.
    if (options.editUserEmail) {
        const alvo = String(options.editUserEmail).toLowerCase();
        const idx = data.users.findIndex((u) => String(u.emailLogin || u.EmailLogin || u.email || '').toLowerCase() === alvo);
        const btn = idx >= 0 ? mainContent.querySelector(`[data-user-index="${idx}"]`) : null;
        if (btn) btn.click();
        else showToast('Não achei esse usuário pra abrir a edição automaticamente.', true);
    }
}


// ── Configurações: cartão compacto + linha com chave liga/desliga ────────
function cfgToggle(id, rotulo, ligado, dica = '') {
    return `
        <label class="cfg-row cfg-toggle-row" for="${id}">
            <span class="cfg-row-txt">${escapeHtml(rotulo)}${dica ? `<small>${escapeHtml(dica)}</small>` : ''}</span>
            <span class="toggle-switch"><input type="checkbox" id="${id}" ${ligado ? 'checked' : ''}><span class="toggle-slider"></span></span>
        </label>`;
}

function cfgCard(icone, titulo, desc, corpo, rodape, { semAviso = false } = {}) {
    return `
        <section class="card cfg-card"${semAviso ? '' : ' data-cfg-card'}>
            <div class="cfg-head">
                <h3 class="cfg-title"><span aria-hidden="true">${icone}</span> ${escapeHtml(titulo)}</h3>
                <p class="cfg-desc">${escapeHtml(desc)}</p>
            </div>
            <div class="cfg-body">${corpo}</div>
            <div class="cfg-foot">${rodape}<span class="cfg-dirty" hidden>● Alterações não salvas</span></div>
        </section>`;
}

// Aviso de "alterações não salvas" por cartão: compara com o valor de
// quando a tela abriu e some quando aquele cartão é salvo.
function ligarAvisoNaoSalvo() {
    document.querySelectorAll('[data-cfg-card]').forEach((card) => {
        const campos = () => [...card.querySelectorAll('.cfg-body input:not([type=file]), .cfg-body select, .cfg-body textarea')];
        const valor = (el) => (el.type === 'checkbox' ? String(el.checked) : el.value);
        let base = campos().map(valor).join('|');
        const aviso = card.querySelector('.cfg-dirty');
        const atualizar = () => {
            const sujo = campos().map(valor).join('|') !== base;
            aviso.hidden = !sujo;
            card.classList.toggle('is-dirty', sujo);
        };
        card.addEventListener('input', atualizar);
        card.addEventListener('change', atualizar);
        // Só "limpa" quando o salvar deste cartão deu certo (saveEmailConfig
        // avisa com o evento 'cfg-salvo').
        let pendente = null;
        let pendenteEm = 0;
        card.querySelector('.cfg-save')?.addEventListener('click', () => { pendente = campos().map(valor).join('|'); pendenteEm = Date.now(); }, true);
        document.addEventListener('cfg-salvo', () => {
            if (pendente === null || Date.now() - pendenteEm > 35000) { pendente = null; return; }
            base = pendente; pendente = null; atualizar();
        });
    });
}


let _saudeData = null;

async function loadSaudeTab() {
    const container = document.getElementById('saude-content');
    if (!container) return;
    if (!_saudeData) {
        try {
            const result = await callAPI('getHealthPanel', { user: state.currentUser });
            _saudeData = result.status === 'success' ? result.data : null;
        } catch (e) { _saudeData = null; }
    }
    if (!_saudeData) {
        container.innerHTML = '<p class="helper-text">Não foi possível carregar o painel de saúde.</p>';
        return;
    }
    const d = _saudeData;
    const geoTem = d.radarGeocodingLimite > 0;
    // Versão do app (antes ficava no cabeçalho de todas as telas).
    const appVersion = (typeof window !== 'undefined' && window.__APP_VERSION__) || null;
    container.innerHTML = `
        <div class="admin-stats-row" style="margin-bottom:1rem">
            ${appVersion ? `<div class="admin-stat">
                <div class="admin-stat-body">
                    <strong class="admin-stat-num" title="Build ${escapeHtml(String(appVersion.label || ''))} · commit ${escapeHtml(String(appVersion.short || ''))}">v${escapeHtml(String(appVersion.build))}</strong>
                    <span class="admin-stat-lbl">Versão do app</span>
                </div>
            </div>` : ''}
            <div class="admin-stat">
                <div class="admin-stat-body">
                    <strong class="admin-stat-num">${d.usuariosAtivos7d}/${d.totalUsuarios}</strong>
                    <span class="admin-stat-lbl">Usuários ativos (7 dias)</span>
                </div>
            </div>
            ${geoTem ? `<div class="admin-stat">
                <div class="admin-stat-body">
                    <strong class="admin-stat-num">${d.radarGeocodingUsado}/${d.radarGeocodingLimite}</strong>
                    <span class="admin-stat-lbl">Cota de geocoding do Radar (mês)</span>
                </div>
            </div>` : ''}
        </div>
        <p class="dash-section-heading">Tamanho das abas</p>
        <div class="admin-user-table-wrap">
            <table class="admin-user-table">
                <thead><tr><th>Aba</th><th>Registros</th></tr></thead>
                <tbody>
                    <tr><td data-label="Aba">Visitas</td><td data-label="Registros">${d.registros.visitas}</td></tr>
                    <tr><td data-label="Aba">Propostas</td><td data-label="Registros">${d.registros.propostas}</td></tr>
                    <tr><td data-label="Aba">Funil</td><td data-label="Registros">${d.registros.funil}</td></tr>
                    <tr><td data-label="Aba">Contratos</td><td data-label="Registros">${d.registros.contratos}</td></tr>
                    <tr><td data-label="Aba">Manutenções</td><td data-label="Registros">${d.registros.manutencoes}</td></tr>
                </tbody>
            </table>
        </div>
    `;
}


let _clientesPrincipaisData = null;

// Antes: a lista só carregava DEPOIS da busca de clientes (formData) e a
// resposta caía no contêiner antigo quando a tela era redesenhada no meio
// (dados frescos chegando) — ficava "Carregando..." pra sempre. Agora a
// lista carrega sozinha, com limite de tempo, escreve no contêiner que
// estiver na tela e mostra erro claro com "Tentar de novo".
let _clientesPrincipaisPromise = null;
const CP_LIMITE_MS = 20000;

function wireClientesPrincipaisBusca() {
    const input = document.getElementById('cp-add-input');
    const menu = document.getElementById('cp-add-menu');
    if (!input || !menu || input.dataset.wired) return;
    input.dataset.wired = '1';
    ensureFormData().then((fd) => {
        const clientes = (fd && fd.data && fd.data.clientes) || [];
        initializeSearchableInput({
            input, menu,
            items: clientes.map((c) => clienteSearchItem(c)),
            onSelect: async (nome) => {
                input.value = '';
                const result = await callAPI('addClientePrincipal', { cliente: nome, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
                if (result.status === 'success') {
                    showToast(`"${nome}" adicionado aos Clientes Principais.`);
                    _clientesPrincipaisData = null;
                    loadClientesPrincipaisTab();
                } else {
                    showToast(result.message || 'Não foi possível adicionar.', true);
                }
            }
        });
    }).catch(() => { input.placeholder = 'Busca de clientes indisponível agora'; });
}

async function loadClientesPrincipaisTab() {
    if (!document.getElementById('clientes-principais-content')) return;
    wireClientesPrincipaisBusca();
    const alvo = () => document.getElementById('clientes-principais-content');

    if (!_clientesPrincipaisData) {
        const c = alvo();
        if (c && !c.querySelector('.cp-row')) c.innerHTML = '<div class="dl-loading" style="margin:0"><span class="dots-spinner"></span> Carregando clientes principais...</div>';
        if (!_clientesPrincipaisPromise) {
            const limite = new Promise((_, rej) => setTimeout(() => rej(new Error('O servidor demorou para responder.')), CP_LIMITE_MS));
            _clientesPrincipaisPromise = Promise.race([callAPI('getClientesPrincipais', { user: state.currentUser }), limite])
                .then((r) => {
                    if (!r || r.status !== 'success') throw new Error((r && r.message) || 'Resposta inválida do servidor.');
                    _clientesPrincipaisData = r.clientesPrincipais || [];
                })
                .finally(() => { _clientesPrincipaisPromise = null; });
        }
        try {
            await _clientesPrincipaisPromise;
        } catch (e) {
            const c2 = alvo();
            if (c2) {
                c2.innerHTML = `
                    <div class="cp-erro" role="alert">
                        <span>⚠️ Não foi possível carregar os Clientes Principais. ${escapeHtml(e.message || '')}</span>
                        <button type="button" class="mini-button" id="cp-tentar">Tentar de novo</button>
                    </div>`;
                c2.querySelector('#cp-tentar').addEventListener('click', () => loadClientesPrincipaisTab());
            }
            return;
        }
    }
    const c3 = alvo();
    if (c3) renderClientesPrincipaisList(c3, _clientesPrincipaisData);
}

function renderClientesPrincipaisList(container, list) {
    if (!list.length) {
        container.innerHTML = '<p class="helper-text">Nenhum cliente principal cadastrado ainda.</p>';
        return;
    }
    container.innerHTML = list.map((c) => `
        <div class="cp-row" data-id="${escapeHtml(c.id)}">
            <div class="cp-row-info">
                <strong>${escapeHtml(c.cliente)}</strong>
                <span class="helper-text">${c.vendedores ? escapeHtml(c.vendedores) + ' · ' : ''}${c.emDia ? `relatório em dia (${escapeHtml(c.ultimoRelatorioEm)})` : 'sem relatório este mês'}</span>
            </div>
            <div class="cp-row-actions">
                <span class="status-pill ${c.emDia ? 'status-concluido' : 'status-aguardando'}">${c.emDia ? '✅ Em dia' : '⚠️ Pendente'}</span>
                <button type="button" class="mini-button mini-button-danger cp-remove-btn" data-id="${escapeHtml(c.id)}" aria-label="Remover" title="Remover">🗑</button>
            </div>
        </div>
    `).join('');
    container.querySelectorAll('.cp-remove-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const id = btn.dataset.id;
            const item = _clientesPrincipaisData.find((c) => c.id === id);
            if (!(await confirmar({ titulo: 'Remover dos Clientes Principais?', texto: 'O cliente só sai desta lista; nada mais é apagado.', botao: 'Remover', resumo: item ? item.cliente : '' }))) return;
            const result = await callAPI('removeClientePrincipal', { id, user: state.currentUser });
            if (result.status === 'success') {
                _clientesPrincipaisData = _clientesPrincipaisData.filter((c) => c.id !== id);
                renderClientesPrincipaisList(container, _clientesPrincipaisData);
                showToast('Removido dos Clientes Principais.');
            } else {
                showToast(result.message || 'Não foi possível remover.', true);
            }
        });
    });
}


// ── Catálogo de Equipamentos (Comodato) ──────────────────────────────────
// Foto + descrição por equipamento — vira a grade "estilo cardápio" que o
// Kadu vê ao registrar o comodato semanal (ver comodatos.js,
// renderComodatoPreencherPage). Separado da lista simples "Equipamentos"
// (lookup-grid acima, usada também pelo Funil) de propósito: aquela só
// precisa de um nome; aqui precisa de nome + descrição + foto, e misturar
// os dois complicaria o editor de lookup genérico sem necessidade.
let _catalogoComodatoData = null;

async function loadCatalogoComodatoTab() {
    const container = document.getElementById('catalogo-comodato-content');
    if (!container) return;
    try {
        const result = await callAPI('getComodatoCatalogo', { user: state.currentUser });
        _catalogoComodatoData = result.status === 'success' ? result.itens : [];
    } catch (e) {
        container.innerHTML = '<p class="helper-text">Não foi possível carregar o catálogo.</p>';
        return;
    }
    renderCatalogoComodatoGrid(container, _catalogoComodatoData);
    document.getElementById('catalogo-comodato-novo')?.addEventListener('click', () => openCatalogoItemModal());
}

function renderCatalogoComodatoGrid(container, list) {
    if (!list.length) {
        container.innerHTML = '<p class="helper-text">Nenhum equipamento no catálogo ainda — o Kadu vê a lista simples de sempre até você cadastrar o primeiro aqui.</p>';
        return;
    }
    container.innerHTML = `<div class="catalogo-item-grid">${list.map((it) => `
        <div class="catalogo-item-card" data-id="${escapeHtml(it.id)}">
            <div class="catalogo-item-photo">${it.fotoUrl ? `<img src="${escapeHtml(it.fotoUrl)}" alt="${escapeHtml(it.nome)}" loading="lazy">` : fieldIconSvg('wrench')}</div>
            <strong class="catalogo-item-nome">${escapeHtml(it.nome)}</strong>
            ${it.descricao ? `<p class="catalogo-item-desc">${escapeHtml(it.descricao)}</p>` : ''}
            <div class="catalogo-item-actions">
                <button type="button" class="text-link" data-catalogo-editar="${escapeHtml(it.id)}">✏️ Editar</button>
                <button type="button" class="text-link" data-catalogo-apagar="${escapeHtml(it.id)}">🗑️ Apagar</button>
            </div>
        </div>`).join('')}</div>`;

    container.querySelectorAll('[data-catalogo-editar]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const item = _catalogoComodatoData.find((it) => it.id === btn.dataset.catalogoEditar);
            if (item) openCatalogoItemModal(item);
        });
    });
    container.querySelectorAll('[data-catalogo-apagar]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const item = _catalogoComodatoData.find((it) => it.id === btn.dataset.catalogoApagar);
            if (!(await confirmar({ titulo: 'Apagar do catálogo?', texto: 'A foto também sai do Drive.', botao: 'Apagar', resumo: item ? item.nome : '' }))) return;
            const result = await callAPI('deleteComodatoCatalogoItem', { id: btn.dataset.catalogoApagar, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
            if (result.status === 'success') {
                showToast('Removido do catálogo.');
                loadCatalogoComodatoTab();
            } else {
                showToast(result.message || 'Não foi possível apagar.', true);
            }
        });
    });
}

async function openCatalogoItemModal(item = null) {
    const editando = !!item;
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    // dataUrl de uma foto nova ainda não enviada — só sobe pro Drive depois
    // que o item em si já foi salvo (uploadComodatoCatalogoFoto exige um Id
    // existente), pra não precisar de um fluxo "salva, abre editar de novo,
    // só aí troca a foto".
    let fotoPendente = '';
    overlay.innerHTML = `
        <div class="modal-card newag-modal">
            <div class="newag-modal-header">
                <span class="newag-modal-header-icon" aria-hidden="true">🔧</span>
                <h3>${editando ? 'Editar equipamento' : 'Novo equipamento'}</h3>
                <button type="button" class="newag-modal-close" id="catalogo-item-close" aria-label="Fechar">✕</button>
            </div>
            <div class="newag-modal-body">
                <div class="form-group full-width">
                    <label for="catalogo-item-nome">Nome *</label>
                    <input type="text" id="catalogo-item-nome" value="${escapeHtml(editando ? item.nome : '')}" placeholder="Ex.: Dispenser de Sabonete Líquido">
                </div>
                <div class="form-group full-width">
                    <label for="catalogo-item-descricao">Descrição</label>
                    <textarea id="catalogo-item-descricao" rows="3" placeholder="Como aparece pro Kadu no cardápio">${escapeHtml(editando ? item.descricao : '')}</textarea>
                </div>
                <div class="form-group full-width">
                    <label>Foto</label>
                    <div class="catalogo-item-foto-preview" id="catalogo-item-foto-preview">
                        ${editando && item.fotoUrl ? `<img src="${escapeHtml(item.fotoUrl)}" alt="Foto do equipamento">` : fieldIconSvg('wrench')}
                    </div>
                    <div class="mnt-foto-actions">
                        <label class="mini-button" for="catalogo-item-foto-camera">📷 Câmera</label>
                        <label class="mini-button" for="catalogo-item-foto-galeria">🖼️ Galeria</label>
                    </div>
                    <input type="file" id="catalogo-item-foto-camera" accept="image/*" capture="environment" hidden>
                    <input type="file" id="catalogo-item-foto-galeria" accept="image/*" hidden>
                </div>
            </div>
            <div class="newag-modal-footer">
                <button type="button" class="secondary-button" id="catalogo-item-cancel">Cancelar</button>
                <button type="button" class="primary-button" id="catalogo-item-save">${editando ? 'Salvar alterações' : 'Salvar'}</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector('#catalogo-item-close').addEventListener('click', close);
    overlay.querySelector('#catalogo-item-cancel').addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    const preview = overlay.querySelector('#catalogo-item-foto-preview');
    ['catalogo-item-foto-camera', 'catalogo-item-foto-galeria'].forEach((inputId) => {
        overlay.querySelector(`#${inputId}`)?.addEventListener('change', async (e) => {
            const file = e.target.files && e.target.files[0];
            e.target.value = '';
            if (!file) return;
            try {
                const { compressImageFile } = await import('../utils/image.js');
                fotoPendente = await compressImageFile(file, { maxDim: 900, quality: 0.75 });
                preview.innerHTML = `<img src="${fotoPendente}" alt="Prévia da foto">`;
            } catch (err) {
                showToast(err.message || 'Falha ao processar a foto.', true);
            }
        });
    });

    overlay.querySelector('#catalogo-item-save').addEventListener('click', async () => {
        const btn = overlay.querySelector('#catalogo-item-save');
        const nome = overlay.querySelector('#catalogo-item-nome').value.trim();
        const descricao = overlay.querySelector('#catalogo-item-descricao').value.trim();
        if (!nome) { showToast('Informe o nome do equipamento.', true); return; }

        setSaving(true, btn, 'Salvando...');
        const result = await callAPI('saveComodatoCatalogoItem', {
            id: editando ? item.id : '', nome, descricao, user: state.currentUser
        }).catch((e) => ({ status: 'error', message: e.message }));
        if (result.status !== 'success') {
            setSaving(false, btn);
            showToast(result.message || 'Não foi possível salvar.', true);
            return;
        }

        if (fotoPendente) {
            const fotoRes = await callAPI('uploadComodatoCatalogoFoto', {
                id: result.item.id, imagem: fotoPendente, user: state.currentUser
            }).catch((e) => ({ status: 'error', message: e.message }));
            if (fotoRes.status !== 'success') {
                showToast(fotoRes.message || 'Equipamento salvo, mas a foto não pôde ser enviada.', true);
            }
        }

        close();
        showToast(editando ? 'Equipamento atualizado.' : 'Equipamento adicionado ao catálogo.');
        loadCatalogoComodatoTab();
    });
}


export function bindAdminEvents(data) {
    // Tabs
    document.querySelectorAll('.admin-tab').forEach((tab) => {
        tab.addEventListener('click', () => {
            activeAdminTab = tab.dataset.tab;
            document.querySelectorAll('.admin-tab').forEach((t) => t.classList.remove('active'));
            document.querySelectorAll('.admin-tab-panel').forEach((p) => p.classList.remove('active'));
            tab.classList.add('active');
            const panel = document.getElementById(`admin-tab-${tab.dataset.tab}`);
            if (panel) { panel.classList.add('active'); }
            if (tab.dataset.tab === 'saude') { loadSaudeTab(); }
            if (tab.dataset.tab === 'listas') { loadClientesPrincipaisTab(); loadCatalogoComodatoTab(); }
        });
    });

    document.getElementById('admin-force-refresh-btn')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        setSaving(true, btn, 'Atualizando...');
        const r = await callAPI('forceRefreshData', { user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
        setSaving(false, btn);
        if (r && r.status === 'success') {
            // Avisar o servidor não basta: o próprio aparelho de quem
            // clicou ainda tem o formData salvo em localStorage, e só
            // rechecaria a versão em segundo plano (sem refletir na tela já
            // renderizada). Limpa aqui também pra valer imediatamente.
            clearFormDataCache();
            showToast(r.message || 'Atualizado.');
        } else {
            showToast((r && r.message) || 'Não foi possível atualizar.', true);
        }
    });

    document.getElementById('btn-comunicado-geral').addEventListener('click', () => openComunicadoGeralModal(data.users.length));

    document.getElementById('btn-new-user').addEventListener('click', () => {
        if (document.querySelector('.uif-modal-overlay')) {
            document.querySelector('.uif-modal-overlay .uif-nome').focus();
            return;
        }
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay uif-modal-overlay';
        overlay.innerHTML = `
            <div class="modal-card modal-card-wide uif-modal">
                <div class="uif-header">
                    <div class="user-avatar-initials" style="background:#e2e8f0;color:#64748b;font-size:1rem">+</div>
                    <span class="uif-title">Novo Usuário</span>
                </div>
                <div class="uif-grid">
                    <div class="uif-field">
                        <label>Nome</label>
                        <input type="text" class="uif-nome" placeholder="Nome completo">
                    </div>
                    <div class="uif-field">
                        <label>E-mail</label>
                        <input type="email" class="uif-email" placeholder="email@empresa.com">
                    </div>
                    <div class="uif-field">
                        <label>Nome de login <span class="uif-hint">(pra entrar com PIN, ex.: "bruno")</span></label>
                        <input type="text" class="uif-nome-login" placeholder="Opcional — em branco usa o nome completo">
                    </div>
                    <div class="uif-field">
                        <label>Senha <span class="uif-req">*</span> <span class="uif-hint">(4 números)</span></label>
                        <input type="password" class="uif-senha" placeholder="0000" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="new-password">
                    </div>
                    <div class="uif-field">
                        <label>Região</label>
                        <input type="text" class="uif-gerencia" placeholder="Região">
                    </div>
                    <div class="uif-field">
                        <label>Região(ões) extra <span class="uif-hint">(vê também, só leitura — ex.: p/ outro gerente)</span></label>
                        <input type="text" class="uif-gerencia-extra" placeholder="Ex.: SRJP, Marília">
                    </div>
                    <div class="uif-field">
                        <label>Cargo</label>
                        <select class="uif-perfil">${renderSimpleOptions(['Vendedor', 'Gerente', 'Tecnico', 'Administrativo', 'Admin'], '')}</select>
                    </div>
                    <div class="uif-field">
                        <label>Meta mensal (visitas)</label>
                        <input type="number" class="uif-meta" min="0" placeholder="Ex.: 40">
                    </div>
                    <div class="uif-field">
                        <label>WhatsApp <span class="uif-hint">(com DDD, ex.: 14 99999-8888)</span></label>
                        <input type="text" class="uif-whatsapp" placeholder="(14) 99999-8888">
                    </div>
                    <div class="uif-field uif-session-field">
                        <label>Sessão</label>
                        <label class="uif-session-check"><input type="checkbox" class="uif-no-expiry"> Não expirar após 8 horas</label>
                    </div>
                    ${renderPermFieldsHtml({})}
                    ${renderTelasFieldHtml([])}
                </div>
                <div class="uif-actions">
                    <button type="button" class="uif-cancel">Cancelar</button>
                    <button type="button" class="uif-save">Criar Usuário</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
        const onKey = (e) => { if (e.key === 'Escape') close(); };
        document.addEventListener('keydown', onKey);
        overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
        overlay.querySelector('.uif-nome').focus();

        overlay.querySelector('.uif-cancel').addEventListener('click', close);
        overlay.querySelector('.uif-save').addEventListener('click', async () => {
            const senha = overlay.querySelector('.uif-senha').value.trim();
            if (!senha) { showToast('Informe a senha para o novo usuário.', true); return; }
            if (!/^\d{4}$/.test(senha)) { showToast('A senha precisa ter exatamente 4 números.', true); return; }
            const saveBtn = overlay.querySelector('.uif-save');
            setSaving(true, saveBtn, 'Criando...');
            const result = await saveUser({
                originalEmail: '',
                emailLogin: overlay.querySelector('.uif-email').value.trim(),
                nomeVendedor: overlay.querySelector('.uif-nome').value.trim(),
                nomeLogin: overlay.querySelector('.uif-nome-login').value.trim(),
                senha,
                gerencia: overlay.querySelector('.uif-gerencia').value.trim(),
                gerenciaExtra: overlay.querySelector('.uif-gerencia-extra').value.trim(),
                perfil: overlay.querySelector('.uif-perfil').value,
                metaVisitasMes: overlay.querySelector('.uif-meta').value.trim(),
                telefoneWhatsapp: overlay.querySelector('.uif-whatsapp').value.trim(),
                sessaoSemExpiracao: overlay.querySelector('.uif-no-expiry').checked,
                ...readPermFieldsValue(overlay),
                ...readTelasFieldValue(overlay)
            });
            if (result.status === 'success') {
                showToast('Usuário criado.');
                close();
                renderAdminPage();
            } else {
                showToast(result.message || 'Não foi possível criar.', true);
                setSaving(false, saveBtn);
            }
        });
    });

    document.querySelectorAll('[data-user-index]').forEach((btn) => {
        btn.addEventListener('click', () => {
            if (document.querySelector('.uif-modal-overlay')) {
                document.querySelector('.uif-modal-overlay .uif-nome').focus();
                return;
            }
            const user = state.adminData.users[Number(btn.dataset.userIndex)];
            const id = user.id || user.Id || '';
            const email = user.emailLogin || user.EmailLogin || user.email || '';
            const nome = user.nomeVendedor || user.NomeVendedor || user.name || '';
            const inativo = user.ativo === false;
            const perfil = user.perfil || user.Perfil || user.profile || '';
            const gerencia = (user.gerencia || user.Gerencia || '') === '-' ? '' : (user.gerencia || user.Gerencia || '');
            const gerenciaExtra = user.gerenciaExtra || user.GerenciaExtra || '';
            const metaVisitasMes = user.metaVisitasMes || user.MetaVisitasMes || '';
            const nomeLogin = user.nomeLogin || user.NomeLogin || '';
            const noExpiry = user.sessaoSemExpiracao === true || String(user.sessaoSemExpiracao || user.SessaoSemExpiracao || '').trim().toLowerCase() === 'sim';
            // Mostra sem o "55" na frente pro admin editar do jeito que digitou
            // (normalizeTelefoneWhatsapp no backend recoloca ao salvar).
            const telefoneWhatsappRaw = String(user.telefoneWhatsapp || user.TelefoneWhatsapp || '').trim();
            const telefoneWhatsapp = telefoneWhatsappRaw.startsWith('55') && telefoneWhatsappRaw.length > 11
                ? telefoneWhatsappRaw.slice(2) : telefoneWhatsappRaw;
            const perms = {
                permDelete: user.permDelete || user.PermDelete || '',
                permCriarPropostaFunil: user.permCriarPropostaFunil || user.PermCriarPropostaFunil || '',
                permAcessoRadar: user.permAcessoRadar || user.PermAcessoRadar || '',
                permVerTodasVisitas: user.permVerTodasVisitas || user.PermVerTodasVisitas || '',
                permDespesas: user.permDespesas || user.PermDespesas || '',
                permRelatorioEspecial: user.permRelatorioEspecial || user.PermRelatorioEspecial || '',
                permFotosVisita: user.permFotosVisita || user.PermFotosVisita || '',
                permVariasVisitas: user.permVariasVisitas || user.PermVariasVisitas || ''
            };
            const pc = profileClass(perfil);

            const overlay = document.createElement('div');
            overlay.className = 'modal-overlay uif-modal-overlay';
            overlay.innerHTML = `
                <div class="modal-card modal-card-wide uif-modal">
                    <div class="uif-header">
                        <div class="user-avatar-initials ${pc}">${escapeHtml(getInitials(nome))}</div>
                        <span class="uif-title">${escapeHtml(titleCase(nome))}</span>
                    </div>
                    <div class="uif-grid">
                        <div class="uif-field">
                            <label>Nome</label>
                            <input type="text" class="uif-nome" value="${escapeHtml(nome)}" placeholder="Nome completo">
                        </div>
                        <div class="uif-field">
                            <label>E-mail</label>
                            <input type="email" class="uif-email" value="${escapeHtml(email)}" placeholder="E-mail">
                        </div>
                        <div class="uif-field">
                            <label>Nome de login <span class="uif-hint">(pra entrar com PIN, ex.: "bruno")</span></label>
                            <input type="text" class="uif-nome-login" value="${escapeHtml(nomeLogin)}" placeholder="Opcional — em branco usa o nome completo">
                        </div>
                        <div class="uif-field">
                            <label>Senha: <strong>cadastrada</strong> <span class="uif-hint">(4 números — em branco = manter)</span></label>
                            <input type="password" class="uif-senha" placeholder="0000" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="new-password">
                        </div>
                        <div class="uif-field">
                            <label>Região</label>
                            <input type="text" class="uif-gerencia" value="${escapeHtml(gerencia)}" placeholder="Região">
                        </div>
                        <div class="uif-field">
                            <label>Região(ões) extra <span class="uif-hint">(vê também, só leitura — ex.: p/ outro gerente)</span></label>
                            <input type="text" class="uif-gerencia-extra" value="${escapeHtml(gerenciaExtra)}" placeholder="Ex.: SRJP, Marília">
                        </div>
                        <div class="uif-field">
                            <label>Cargo</label>
                            <select class="uif-perfil">${renderSimpleOptions(['Vendedor', 'Gerente', 'Tecnico', 'Administrativo', 'Admin'], perfil)}</select>
                        </div>
                        <div class="uif-field">
                            <label>Meta mensal (visitas)</label>
                            <input type="number" class="uif-meta" min="0" value="${escapeHtml(String(metaVisitasMes))}" placeholder="Ex.: 40">
                        </div>
                        <div class="uif-field">
                            <label>WhatsApp <span class="uif-hint">(com DDD, ex.: 14 99999-8888)</span></label>
                            <input type="text" class="uif-whatsapp" value="${escapeHtml(telefoneWhatsapp)}" placeholder="(14) 99999-8888">
                        </div>
                        <div class="uif-field uif-session-field">
                            <label>Sessão</label>
                            <label class="uif-session-check"><input type="checkbox" class="uif-no-expiry" ${noExpiry ? 'checked' : ''}> Não expirar após 8 horas</label>
                        </div>
                        ${renderPermFieldsHtml(perms)}
                        ${renderTelasFieldHtml(user.telasBloqueadas)}
                    </div>
                    <div class="uif-pin-row">
                        <span>PIN de acesso rápido: <strong>${user.hasPin ? 'ativo' : 'não cadastrado'}</strong></span>
                        <div class="uif-pin-set">
                            <input type="text" class="uif-pin-input" inputmode="numeric" pattern="[0-9]*" maxlength="4" placeholder="Novo PIN (4 dígitos)">
                            <button type="button" class="text-link uif-pin-save">${user.hasPin ? 'Trocar PIN' : 'Definir PIN'}</button>
                        </div>
                        ${user.hasPin ? '<button type="button" class="text-link uif-pin-remove">Remover PIN</button>' : ''}
                    </div>
                    <div class="uif-danger-zone">
                        <span class="uif-danger-label">${inativo ? 'Conta desativada — não consegue entrar no app.' : 'Zona de risco'}</span>
                        <div class="uif-danger-btns">
                            <button type="button" class="text-link uif-toggle-ativo">${inativo ? 'Reativar usuário' : 'Desativar usuário'}</button>
                            <button type="button" class="mini-button mini-button-danger uif-delete">Excluir usuário</button>
                        </div>
                    </div>
                    <div class="uif-actions">
                        <button type="button" class="uif-cancel">Cancelar</button>
                        <button type="button" class="uif-save">Salvar</button>
                    </div>
                </div>`;
            document.body.appendChild(overlay);
            const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
            const onKey = (e) => { if (e.key === 'Escape') close(); };
            document.addEventListener('keydown', onKey);
            overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
            overlay.querySelector('.uif-nome').focus();

            overlay.querySelector('.uif-cancel').addEventListener('click', close);

            // Validação + payload do formulário principal, reaproveitados
            // pelos botões de PIN abaixo — eles fechavam o modal na hora,
            // descartando qualquer edição pendente (ex.: senha digitada)
            // que o admin ainda não tivesse confirmado em "Salvar".
            const validateSenha = () => {
                const senhaEdit = overlay.querySelector('.uif-senha').value.trim();
                if (senhaEdit && !/^\d{4}$/.test(senhaEdit)) { showToast('A senha precisa ter exatamente 4 números.', true); return null; }
                return senhaEdit;
            };
            const buildUserPayload = (senhaEdit) => ({
                id,
                originalEmail: email,
                emailLogin: overlay.querySelector('.uif-email').value.trim(),
                nomeVendedor: overlay.querySelector('.uif-nome').value.trim(),
                nomeLogin: overlay.querySelector('.uif-nome-login').value.trim(),
                senha: senhaEdit,
                gerencia: overlay.querySelector('.uif-gerencia').value.trim(),
                gerenciaExtra: overlay.querySelector('.uif-gerencia-extra').value.trim(),
                perfil: overlay.querySelector('.uif-perfil').value,
                metaVisitasMes: overlay.querySelector('.uif-meta').value.trim(),
                telefoneWhatsapp: overlay.querySelector('.uif-whatsapp').value.trim(),
                sessaoSemExpiracao: overlay.querySelector('.uif-no-expiry').checked,
                ...readPermFieldsValue(overlay),
                ...readTelasFieldValue(overlay)
            });

            overlay.querySelector('.uif-pin-save').addEventListener('click', async (ev) => {
                const b = ev.currentTarget;
                const pin = overlay.querySelector('.uif-pin-input').value.trim();
                if (!/^\d{4}$/.test(pin)) { showToast('O PIN precisa ter 4 dígitos.', true); return; }
                const senhaEdit = validateSenha();
                if (senhaEdit === null) return;
                setSaving(true, b, 'Salvando...');
                const nomeLoginVal = overlay.querySelector('.uif-nome-login').value.trim();
                const pinResult = await callAPI('adminSetPin', { id, email, pin, nomeLogin: nomeLoginVal }).catch((e) => ({ status: 'error', message: e.message }));
                if (!pinResult || pinResult.status !== 'success') {
                    showToast((pinResult && pinResult.message) || 'Não foi possível salvar o PIN.', true);
                    setSaving(false, b);
                    return;
                }
                // Salva o resto do formulário logo em seguida (o PIN precisa
                // terminar de gravar primeiro — se rodasse em paralelo, o
                // salvamento do formulário poderia ler a linha antes do PIN
                // chegar na planilha e sobrescrever o PIN novo com o antigo).
                const userResult = await saveUser(buildUserPayload(senhaEdit));
                showToast(userResult.status === 'success'
                    ? 'PIN e usuário salvos.'
                    : 'PIN salvo, mas ' + (userResult.message || 'não foi possível salvar o restante do usuário.'), userResult.status !== 'success');
                close();
                renderAdminPage();
            });
            overlay.querySelector('.uif-pin-remove')?.addEventListener('click', async (ev) => {
                const b = ev.currentTarget;
                const senhaEdit = validateSenha();
                if (senhaEdit === null) return;
                b.disabled = true;
                const pinResult = await callAPI('removePin', { id, email }).catch(() => null);
                if (!pinResult || pinResult.status !== 'success') {
                    showToast((pinResult && pinResult.message) || 'Não foi possível remover o PIN.', true);
                    b.disabled = false;
                    return;
                }
                const userResult = await saveUser(buildUserPayload(senhaEdit));
                showToast(userResult.status === 'success'
                    ? 'PIN removido e usuário salvo.'
                    : 'PIN removido, mas ' + (userResult.message || 'não foi possível salvar o restante do usuário.'), userResult.status !== 'success');
                close();
                renderAdminPage();
            });
            overlay.querySelector('.uif-toggle-ativo').addEventListener('click', async (ev) => {
                const b = ev.currentTarget;
                const acao = inativo ? 'Reativar' : 'Desativar';
                if (!confirm(`${acao} o usuário "${titleCase(nome)}"?${inativo ? '' : ' Ele deixa de conseguir entrar no app, mas todo o histórico é mantido.'}`)) return;
                setSaving(true, b, `${acao === 'Reativar' ? 'Reativando' : 'Desativando'}...`);
                const r = await callAPI('setUserAtivo', { id, emailLogin: email, ativo: inativo ? 'Sim' : 'Nao', user: state.currentUser }).catch(() => null);
                if (r && r.status === 'success') {
                    showToast(r.message || 'Feito.');
                    close();
                    renderAdminPage();
                } else {
                    showToast((r && r.message) || 'Não foi possível concluir.', true);
                    setSaving(false, b);
                }
            });
            overlay.querySelector('.uif-delete').addEventListener('click', async (ev) => {
                const b = ev.currentTarget;
                if (!(await confirmar({ titulo: 'Excluir este usuário de vez?', texto: 'Não dá pra desfazer.', botao: 'Excluir usuário', resumo: titleCase(nome) }))) return;
                setSaving(true, b, 'Excluindo...');
                const r = await callAPI('deleteUser', { id, emailLogin: email, user: state.currentUser }).catch(() => null);
                if (r && r.status === 'success') {
                    showToast(r.message || 'Usuário excluído.');
                    close();
                    renderAdminPage();
                } else if (r && r.code === 'HAS_HISTORY') {
                    setSaving(false, b);
                    if (confirm(`${r.message}\n\nDesativar agora?`)) {
                        setSaving(true, b, 'Desativando...');
                        const r2 = await callAPI('setUserAtivo', { id, emailLogin: email, ativo: 'Nao', user: state.currentUser }).catch(() => null);
                        if (r2 && r2.status === 'success') { showToast(r2.message || 'Usuário desativado.'); close(); renderAdminPage(); }
                        else { showToast((r2 && r2.message) || 'Não foi possível desativar.', true); setSaving(false, b); }
                    }
                } else {
                    showToast((r && r.message) || 'Não foi possível excluir.', true);
                    setSaving(false, b);
                }
            });
            overlay.querySelector('.uif-save').addEventListener('click', async () => {
                const senhaEdit = validateSenha();
                if (senhaEdit === null) return;
                const saveBtn = overlay.querySelector('.uif-save');
                setSaving(true, saveBtn, 'Salvando...');
                const result = await saveUser(buildUserPayload(senhaEdit));
                if (result.status === 'success') {
                    showToast('Usuário salvo.');
                    close();
                    renderAdminPage();
                } else {
                    showToast(result.message || 'Não foi possível salvar.', true);
                    setSaving(false, saveBtn);
                }
            });
        });
    });

    document.querySelectorAll('.email-copy-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            navigator.clipboard?.writeText(btn.dataset.email).then(() => showToast('E-mail copiado.'));
        });
    });

    document.querySelectorAll('[data-notify-email]').forEach((btn) => {
        btn.addEventListener('click', () => openNotifyUserModal(btn.dataset.notifyEmail, btn.dataset.notifyNome));
    });

    // Busca + filtros de Usuários (só escondem linhas; nada muda no cadastro).
    {
        const busca = document.getElementById('au-busca');
        const fPerfil = document.getElementById('au-f-perfil');
        const fRegiao = document.getElementById('au-f-regiao');
        const norm = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        const aplicar = () => {
            const q = norm(busca?.value).trim();
            const qd = q.replace(/\D/g, '');
            const pf = fPerfil?.value || '';
            const rg = fRegiao?.value || '';
            let n = 0;
            const linhas = document.querySelectorAll('#admin-tab-users .admin-user-row');
            linhas.forEach((tr) => {
                const txt = norm(tr.dataset.auBusca);
                const okBusca = !q || txt.includes(q) || (qd.length >= 3 && txt.replace(/\D/g, '').includes(qd));
                const ok = okBusca && (!pf || tr.dataset.auPerfil === pf) && (!rg || tr.dataset.auRegiao === rg);
                tr.hidden = !ok;
                if (ok) n++;
            });
            const filtrando = q || pf || rg;
            document.getElementById('au-count').textContent = filtrando ? `${n} de ${linhas.length} usuário(s)` : `${linhas.length} usuário(s)`;
            document.getElementById('au-vazio').hidden = n > 0;
        };
        busca?.addEventListener('input', aplicar);
        fPerfil?.addEventListener('change', aplicar);
        fRegiao?.addEventListener('change', aplicar);
    }

    document.querySelectorAll('[data-row-toggle]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const row = btn.closest('.admin-user-row');
            const collapsed = row.classList.toggle('row-collapsed');
            btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        });
    });

    ligarListas(data);

    // Configurações gerais: período de carregamento
    document.getElementById('save-load-dias')?.addEventListener('click', async () => {
        const dias = parseInt(document.getElementById('config-load-dias').value, 10);
        const result = await saveEmailConfig({ load_dias: String(dias) });
        if (result.status === 'success') {
            showToast('Configuração salva.');
            state.loadDias = dias;
            saveCache('visits', null);
            saveCache('proposals', null);
            saveCache('funil', null);
        } else {
            showToast(result.message || 'Não foi possível salvar.', true);
        }
    });

    document.getElementById('save-visita-multi-tipo')?.addEventListener('click', async () => {
        const ligado = document.getElementById('config-visita-multi-tipo').checked;
        const result = await saveEmailConfig({ visita_multi_tipo: ligado ? 'true' : 'false' });
        if (result.status === 'success') {
            showToast('Configuração salva.');
            if (state.formData) { state.formData.multiTipoVisita = ligado; }
        } else {
            showToast(result.message || 'Não foi possível salvar.', true);
        }
    });

    document.getElementById('save-resumo-diario')?.addEventListener('click', async () => {
        const result = await saveEmailConfig({
            resumo_diario_admin: document.getElementById('config-resumo-admin').checked ? 'true' : 'false',
            resumo_diario_gerente: document.getElementById('config-resumo-gerente').checked ? 'true' : 'false',
            resumo_diario_vendedor: document.getElementById('config-resumo-vendedor').checked ? 'true' : 'false'
        });
        if (result.status === 'success') { showToast('Configuração salva.'); }
        else { showToast(result.message || 'Não foi possível salvar.', true); }
    });

    document.getElementById('test-resumo-diario')?.addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        setSaving(true, btn, 'Enviando...');
        const result = await callAPI('testResumoDiario', { user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
        setSaving(false, btn);
        if (result.status === 'success') { showToast(result.message, result.emailEnviado === false); }
        else { showToast(result.message || 'Não foi possível testar.', true); }
    });

    document.getElementById('save-lembrete-agendamento')?.addEventListener('click', async () => {
        const result = await saveEmailConfig({
            lembrete_agendamento_ativo: document.getElementById('config-lembrete-agendamento').checked ? 'true' : 'false',
            lembrete_agendamento_dia_ativo: document.getElementById('config-lembrete-agendamento-dia').checked ? 'true' : 'false'
        });
        if (result.status === 'success') { showToast('Configuração salva.'); }
        else { showToast(result.message || 'Não foi possível salvar.', true); }
    });

    document.getElementById('test-lembrete-agendamento')?.addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        setSaving(true, btn, 'Enviando...');
        const result = await callAPI('testLembreteAgendamento', { user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
        setSaving(false, btn);
        if (result.status === 'success') { showToast(result.message, result.emailEnviado === false); }
        else { showToast(result.message || 'Não foi possível testar.', true); }
    });

    document.getElementById('backfill-agendamentos-campanha')?.addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        setSaving(true, btn, 'Aplicando...');
        const result = await callAPI('backfillAgendamentosCampanha', { user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
        setSaving(false, btn);
        if (result.status === 'success') { showToast(result.message); }
        else { showToast(result.message || 'Não foi possível aplicar.', true); }
    });

    document.getElementById('close-agendamentos-campanha-concluida')?.addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        setSaving(true, btn, 'Fechando...');
        const result = await callAPI('closeAgendamentosCampanhasConcluidas', { user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
        setSaving(false, btn);
        if (result.status === 'success') { showToast(result.message); }
        else { showToast(result.message || 'Não foi possível fechar.', true); }
    });

    document.getElementById('save-lembrete-clientes')?.addEventListener('click', async () => {
        const result = await saveEmailConfig({
            lembrete_atualizar_clientes_ativo: document.getElementById('config-lembrete-clientes').checked ? 'true' : 'false'
        });
        if (result.status === 'success') { showToast('Configuração salva.'); }
        else { showToast(result.message || 'Não foi possível salvar.', true); }
    });

    document.getElementById('test-lembrete-clientes')?.addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        setSaving(true, btn, 'Enviando...');
        const result = await callAPI('testLembreteClientes', { user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
        setSaving(false, btn);
        if (result.status === 'success') { showToast(result.message); }
        else { showToast(result.message || 'Não foi possível testar.', true); }
    });

    // Permissões (Gerente/Vendedor): apagar registros, criar Proposta/Funil, acessar Radar, editar Manutenção assinada
    document.getElementById('save-permissoes')?.addEventListener('click', async () => {
        const permitirApagar = document.getElementById('config-permitir-apagar').checked;
        const permitirCriar = document.getElementById('config-permitir-criar').checked;
        const permitirRadar = document.getElementById('config-permitir-radar').checked;
        const permitirEditarManutencao = document.getElementById('config-permitir-editar-manutencao').checked;
        const desativarRadar = document.getElementById('config-desativar-radar').checked;
        const result = await saveEmailConfig({
            permitir_apagar_outros: permitirApagar ? 'true' : 'false',
            permitir_criar_proposta_funil: permitirCriar ? 'true' : 'false',
            permitir_acesso_radar: permitirRadar ? 'true' : 'false',
            permitir_editar_manutencao_assinada: permitirEditarManutencao ? 'true' : 'false',
            radar_desativado: desativarRadar ? 'true' : 'false'
        });
        if (result.status === 'success') {
            showToast('Configuração salva.');
            saveCache('dashboard', null);
        } else {
            showToast(result.message || 'Não foi possível salvar.', true);
        }
    });

    // Logo da empresa
    {
        const logoInput = document.getElementById('logo-empresa-input');
        const logoSaveBtn = document.getElementById('save-logo-empresa');
        const logoPreview = document.getElementById('logo-empresa-preview');
        let pendingLogoDataUrl = null;

        logoInput?.addEventListener('change', async () => {
            pendingLogoDataUrl = null;
            if (logoSaveBtn) logoSaveBtn.disabled = true;
            const file = logoInput.files && logoInput.files[0];
            if (!file) return;
            try {
                const dataUrl = await resizeImageToDataUrl(file, 220);
                // Margem sob o limite de 50.000 caracteres da célula do
                // Sheets (data:image/...;base64, + o resto da linha já
                // consome uma parte).
                if (dataUrl.length > 45000) {
                    showToast('Imagem grande demais mesmo redimensionada. Tente um arquivo mais simples (PNG/SVG).', true);
                    logoInput.value = '';
                    return;
                }
                pendingLogoDataUrl = dataUrl;
                if (logoSaveBtn) logoSaveBtn.disabled = false;
                if (logoPreview) logoPreview.innerHTML = `<img src="${dataUrl}" alt="Prévia da logo" style="max-width:100%;max-height:100%;object-fit:contain">`;
            } catch (e) {
                showToast(e.message || 'Não foi possível ler essa imagem.', true);
            }
        });

        logoSaveBtn?.addEventListener('click', async () => {
            if (!pendingLogoDataUrl) return;
            setSaving(true, logoSaveBtn, 'Enviando...');
            const result = await saveEmailConfig({ logo_empresa: pendingLogoDataUrl });
            if (result.status === 'success') {
                showToast('Logo salva.');
                await renderAdminPage();
            } else {
                showToast(result.message || 'Não foi possível salvar a logo.', true);
                setSaving(false, logoSaveBtn);
            }
        });

        document.getElementById('remove-logo-empresa')?.addEventListener('click', async (event) => {
            if (!confirm('Remover a logo da empresa?')) return;
            const btn = event.currentTarget;
            setSaving(true, btn, 'Removendo...');
            const result = await saveEmailConfig({ logo_empresa: '' });
            if (result.status === 'success') {
                showToast('Logo removida.');
                await renderAdminPage();
            } else {
                showToast(result.message || 'Não foi possível remover a logo.', true);
                setSaving(false, btn);
            }
        });
    }

    // Modo Manutenção
    document.getElementById('save-manutencao')?.addEventListener('click', async () => {
        const btn = document.getElementById('save-manutencao');
        setSaving(true, btn, 'Salvando...');
        const result = await saveEmailConfig({
            manutencao_ativa: document.getElementById('manutencao-ativa').checked ? 'true' : 'false',
            manutencao_mensagem: document.getElementById('manutencao-mensagem').value.trim()
        });
        if (result.status === 'success') { showToast('Modo manutenção salvo.'); setSaving(false, btn); }
        else { showToast(result.message || 'Não foi possível salvar.', true); setSaving(false, btn); }
    });

    ligarAvisoNaoSalvo();

    bindImportarTab();
    bindContratosLegacyImport();
}

// Botão 🔔 na linha do usuário (Admin → Usuários) — manda uma notificação
// push avulsa pra ele, sem precisar de campanha nenhuma. Só funciona se a
// pessoa já ativou notificações em algum aparelho (ver banner no
// Dashboard); o backend avisa com erro claro quando não tem inscrição.
function openNotifyUserModal(email, nome) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card" style="text-align:left;max-width:420px">
            <h3 style="margin-top:0">🔔 Notificar ${escapeHtml(nome)}</h3>
            <p class="helper-text" style="margin:-0.3rem 0 0.9rem">Manda um aviso direto no celular dela — só funciona se já tiver ativado notificações no app.</p>
            <div class="form-group full-width">
                <label for="notify-title">Título (opcional)</label>
                <input type="text" id="notify-title" placeholder="🔔 Aviso do administrador" maxlength="80">
            </div>
            <div class="form-group full-width">
                <label for="notify-body">Mensagem</label>
                <textarea id="notify-body" rows="4" placeholder="Ex.: Preciso que você atualize o Funil hoje ainda." maxlength="300"></textarea>
            </div>
            <div class="form-actions full-width" style="display:flex;gap:0.5rem">
                <button type="button" class="secondary-button" id="notify-cancel">Fechar</button>
                <button type="button" class="primary-button" id="notify-send">Enviar</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('#notify-cancel').addEventListener('click', close);
    overlay.querySelector('#notify-body').focus();

    overlay.querySelector('#notify-send').addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        const body = overlay.querySelector('#notify-body').value.trim();
        if (!body) { showToast('Escreva a mensagem.', true); return; }
        const title = overlay.querySelector('#notify-title').value.trim();
        setSaving(true, btn, 'Enviando...');
        const r = await callAPI('sendPushNotification', { toEmail: email, title, body, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
        if (r && r.status === 'success') {
            showToast('Notificação enviada.');
            close();
        } else {
            showToast((r && r.message) || 'Não foi possível enviar.', true);
            setSaving(false, btn);
        }
    });
}

// Botão "📢 Comunicado geral" — mesma ideia do 🔔 de um usuário só, mas
// manda pra todos de uma vez (toAll: true no payload). O backend grava um
// aviso na tela de Notificações de cada um (mesmo se o push não chegar em
// algum aparelho), por isso pede confirmação antes — não tem como desfazer
// um comunicado já mandado. Usado em Admin → Usuários (com a contagem já
// carregada) e em Lembretes (sem essa contagem à mão — totalUsuarios fica
// opcional, e o aviso só menciona "todos os usuários" sem número).
export function openComunicadoGeralModal(totalUsuarios) {
    const quantos = totalUsuarios ? `${totalUsuarios} usuário(s) ativos` : 'os usuários ativos';
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card" style="text-align:left;max-width:420px">
            <h3 style="margin-top:0">📢 Comunicado geral</h3>
            <p class="helper-text" style="margin:-0.3rem 0 0.9rem">Manda um aviso pra todos ${quantos} de uma vez — aparece na tela de Notificações de cada um, e como push de verdade pra quem já ativou no aparelho.</p>
            <div class="form-group full-width">
                <label for="comunicado-title">Título (opcional)</label>
                <input type="text" id="comunicado-title" placeholder="📢 Aviso do administrador" maxlength="80">
            </div>
            <div class="form-group full-width">
                <label for="comunicado-body">Mensagem</label>
                <textarea id="comunicado-body" rows="4" placeholder="Ex.: Amanhã é feriado, não haverá expediente." maxlength="300"></textarea>
            </div>
            <div class="form-actions full-width" style="display:flex;gap:0.5rem">
                <button type="button" class="secondary-button" id="comunicado-cancel">Fechar</button>
                <button type="button" class="primary-button" id="comunicado-send">Enviar pra todos</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('#comunicado-cancel').addEventListener('click', close);
    overlay.querySelector('#comunicado-body').focus();

    overlay.querySelector('#comunicado-send').addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        const body = overlay.querySelector('#comunicado-body').value.trim();
        if (!body) { showToast('Escreva a mensagem.', true); return; }
        if (!confirm(`Enviar este comunicado pra todos ${quantos}? Não pode ser desfeito depois.`)) return;
        const title = overlay.querySelector('#comunicado-title').value.trim();
        setSaving(true, btn, 'Enviando...');
        const r = await callAPI('sendPushNotification', { toAll: true, title, body, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
        if (r && r.status === 'success') {
            showToast(r.message || 'Comunicado enviado.');
            close();
        } else {
            showToast((r && r.message) || 'Não foi possível enviar.', true);
            setSaving(false, btn);
        }
    });
}

// Importação da base antiga (Visitas / Propostas). Fluxo em 2 passos:
// "Analisar" (dryRun no servidor) devolve o resumo + os vendedores do
// arquivo que não bateram com o cadastro; a tela monta um de-para (select
// por nome) e "Confirmar importação" reenvia o mesmo CSV (já no navegador,
// sem novo upload) com o mapa preenchido.
const IMPORT_ENTIDADES = {
    'visitas-ativas': { action: 'importVisitasLegacy', extra: { tipo: 'ativas' }, label: 'visita' },
    'visitas-prospeccao': { action: 'importVisitasLegacy', extra: { tipo: 'prospeccao' }, label: 'visita' },
    'propostas': { action: 'importPropostasLegacy', extra: {}, label: 'proposta' },
    'funil': { action: 'importFunilLegacy', extra: {}, label: 'registro' },
    'clientes': { action: 'importClientesLegacy', extra: {}, label: 'cliente' }
};

// Migração pontual: casa os contratos da base antiga (AppSheet) com os já
// cadastrados aqui (por Cliente, desempatando por Cidade/Data quando tem
// mais de um contrato do mesmo cliente) e deixa o admin conferir tudo antes
// de escolher a pasta com os arquivos baixados e confirmar o envio.
// Sem uso depois que essa migração for concluída — pode remover esse bloco
// inteiro (e handleGetContratosLegacyData/lib/data/contratos-legacy.js).
function ctlegacyNorm(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim().replace(/\s+/g, ' ');
}
// Mesma regra de contratos.js (anexoUrl): só conta como "já tem anexo" um
// link http(s) de verdade — valor cru de uma importação antiga quebrada
// (ex.: "CONTRATOS_CLIENTES_Files_/xxx.pdf") não é link nenhum e entra como
// "pronto" igual um contrato sem nada.
function ctlegacyTemAnexoValido(appRow) {
    return /^https?:\/\//i.test(String((appRow && appRow.anexo) || '').trim());
}
function ctlegacyParseDate(v) {
    if (!v) return null;
    const s = String(v);
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
    return null;
}
function bindContratosLegacyImport() {
    const conferirBtn = document.getElementById('ctlegacy-conferir');
    const resultado = document.getElementById('ctlegacy-resultado');
    if (!conferirBtn || !resultado) return;

    // Cada item: { legacy, appRow, candidatos?, status, fileFound }
    let plan = [];

    conferirBtn.addEventListener('click', async () => {
        setSaving(true, conferirBtn, 'Conferindo...');
        resultado.innerHTML = '';
        const [legacyRes, appRes] = await Promise.all([
            callAPI('getContratosLegacyData', { user: state.currentUser }),
            callAPI('getContratos', { user: state.currentUser })
        ]);
        setSaving(false, conferirBtn);
        if (legacyRes.status !== 'success' || appRes.status !== 'success') {
            resultado.innerHTML = `<p class="error-message">${escapeHtml((legacyRes.message || appRes.message) || 'Erro ao carregar os dados.')}</p>`;
            return;
        }

        const legacyRows = legacyRes.contratos || [];
        const appRows = appRes.contratos || [];
        // O ID da base antiga é o mesmo texto que abre o nome do arquivo
        // (ex.: "6247ba12.ANEXO.113201.pdf" → id "6247ba12") — se uma
        // importação anterior preservou esse Id na planilha atual, casar por
        // Id é muito mais confiável que por nome de cliente (sem ambiguidade
        // nenhuma). Só cai pro nome quando não acha por Id.
        const byId = new Map();
        appRows.forEach((row) => {
            const k = String(row.id || '').trim().toLowerCase();
            if (k) byId.set(k, row);
        });
        const byCliente = new Map();
        appRows.forEach((row) => {
            const k = ctlegacyNorm(row.cliente);
            if (!k) return;
            if (!byCliente.has(k)) byCliente.set(k, []);
            byCliente.get(k).push(row);
        });

        // Resolve só pelo nome (+ cidade/data pra desempatar) — é exatamente
        // a lógica que rodava ANTES do casamento por Id existir, usada aqui
        // só pra comparar com o resultado por Id e flagrar quando os dois
        // discordam (sinal de que o envio anterior, feito só por nome, pode
        // ter anexado no contrato errado).
        function resolverPorNome(legacy) {
            const candidatos = byCliente.get(ctlegacyNorm(legacy.cliente)) || [];
            if (!candidatos.length) return { tipo: 'nenhum' };
            if (candidatos.length === 1) return { tipo: 'match', appRow: candidatos[0] };
            const porCidade = candidatos.filter((c) => ctlegacyNorm(c.cidade) === ctlegacyNorm(legacy.cidade));
            const pool = porCidade.length ? porCidade : candidatos;
            if (pool.length === 1) return { tipo: 'match', appRow: pool[0] };
            const legacyDate = ctlegacyParseDate(legacy.data);
            const ordenados = [...pool].sort((a, b) => {
                const da = ctlegacyParseDate(a.data), db = ctlegacyParseDate(b.data);
                const diffA = da && legacyDate ? Math.abs(da - legacyDate) : Infinity;
                const diffB = db && legacyDate ? Math.abs(db - legacyDate) : Infinity;
                return diffA - diffB;
            });
            return { tipo: 'ambiguo', candidatos: ordenados };
        }

        plan = legacyRows.map((legacy) => {
            const porId = byId.get(String(legacy.id || '').trim().toLowerCase());
            const resNome = resolverPorNome(legacy);
            const appRowPorNome = resNome.tipo === 'match' ? resNome.appRow : null;
            const conflito = !!(porId && appRowPorNome && String(porId.id) !== String(appRowPorNome.id));

            if (porId) {
                return {
                    legacy, appRow: porId, matchedBy: 'id', conflito,
                    conflitoNomeApontava: conflito ? appRowPorNome : null,
                    status: ctlegacyTemAnexoValido(porId) ? 'jaTemAnexo' : 'pronto'
                };
            }
            if (appRowPorNome) {
                return { legacy, appRow: appRowPorNome, matchedBy: 'nome', status: ctlegacyTemAnexoValido(appRowPorNome) ? 'jaTemAnexo' : 'pronto' };
            }
            if (resNome.tipo === 'ambiguo') return { legacy, status: 'ambiguo', candidatos: resNome.candidatos };
            return { legacy, status: 'semMatch' };
        });

        renderCtlegacyPlan();
    });

    function countBy(status) { return plan.filter((p) => p.status === status).length; }

    function renderCtlegacyPlan() {
        const prontos = countBy('pronto');
        const jaTem = countBy('jaTemAnexo');
        const semMatch = plan.filter((p) => p.status === 'semMatch');
        const ambiguos = plan.filter((p) => p.status === 'ambiguo');
        const porId = plan.filter((p) => p.matchedBy === 'id').length;
        const porNome = plan.filter((p) => p.matchedBy === 'nome').length;
        const conflitos = plan.filter((p) => p.conflito);

        resultado.innerHTML = `
            <div class="card" style="padding:0.9rem;margin-top:0.85rem;background:var(--bg)">
                <p style="margin:0 0 0.3rem">✅ <strong>${prontos}</strong> contrato(s) casaram certinho — prontos pra procurar o arquivo</p>
                <p style="margin:0 0 0.3rem">⚠️ <strong>${jaTem}</strong> já têm anexo no app — não serão sobrescritos</p>
                <p style="margin:0 0 0.3rem">❓ <strong>${semMatch.length}</strong> sem contrato correspondente cadastrado</p>
                <p style="margin:0">🔀 <strong>${ambiguos.length}</strong> ambíguo(s) — mais de um contrato do mesmo cliente, escolha abaixo</p>
                <p class="helper-text" style="text-align:left;margin:0.5rem 0 0">Casamento: ${porId} pelo Id da base antiga (mais confiável), ${porNome} só pelo nome do cliente.</p>
            </div>
            ${conflitos.length ? `
                <div class="card" style="padding:0.9rem;margin-top:0.75rem;border:1px solid var(--danger, #c0392b)">
                    <p style="margin:0 0 0.6rem"><strong>🚨 ${conflitos.length} possível(is) anexo(s) no contrato errado</strong></p>
                    <p class="helper-text" style="text-align:left;margin:0 0 0.6rem">
                        O Id da base antiga aponta pra um contrato cadastrado diferente do que o nome do cliente
                        apontaria — se você já mandou o anexo desse cliente antes dessa melhoria, pode ter ido
                        pro contrato errado (o da coluna "nome apontava"). Confira os dois.
                    </p>
                    ${conflitos.map((p) => `
                        <div style="margin-bottom:0.6rem;padding-bottom:0.6rem;border-bottom:1px solid var(--border-color,#e5e5e5)">
                            <strong>${escapeHtml(p.legacy.cliente)}</strong> <span class="helper-text">(${escapeHtml(p.legacy.cidade || '')})</span><br>
                            <span class="helper-text">✓ Pelo Id (correto): linha ${escapeHtml(p.appRow.id)} — ${ctlegacyTemAnexoValido(p.appRow) ? 'já tem anexo' : 'SEM anexo ainda'}</span><br>
                            <span class="helper-text">✗ Pelo nome (apontava): linha ${escapeHtml(p.conflitoNomeApontava.id)} — ${ctlegacyTemAnexoValido(p.conflitoNomeApontava) ? 'tem anexo (confira se é esse mesmo)' : 'sem anexo'}</span>
                        </div>
                    `).join('')}
                </div>
            ` : ''}
            ${ambiguos.length ? `
                <div class="card" style="padding:0.9rem;margin-top:0.75rem">
                    <p class="helper-text" style="text-align:left;margin:0 0 0.6rem">Escolha a qual contrato cadastrado cada um se refere (ou deixe "— pular —"):</p>
                    ${ambiguos.map((p, i) => `
                        <div style="display:flex;gap:0.6rem;align-items:center;flex-wrap:wrap;margin-bottom:0.5rem">
                            <span style="min-width:220px">${escapeHtml(p.legacy.cliente)} <span class="helper-text">(${escapeHtml(p.legacy.cidade || '')}, ${escapeHtml(String(p.legacy.data || '').slice(0, 10))})</span></span>
                            <select class="ctlegacy-ambiguo-sel" data-idx="${plan.indexOf(p)}">
                                <option value="">— pular —</option>
                                ${p.candidatos.map((c) => `<option value="${escapeHtml(c.id)}">Linha cadastrada — ${escapeHtml(c.cidade || '—')} — ${escapeHtml(c.data || '—')}${ctlegacyTemAnexoValido(c) ? ' (já tem anexo)' : ''}</option>`).join('')}
                            </select>
                        </div>
                    `).join('')}
                </div>
            ` : ''}
            ${semMatch.length ? `
                <div class="card" style="padding:0.9rem;margin-top:0.75rem">
                    <p class="helper-text" style="text-align:left;margin:0 0 0.4rem">Sem contrato correspondente no app (não cadastrado, ou nome diferente):</p>
                    <p style="margin:0;font-size:0.85rem">${semMatch.map((p) => escapeHtml(p.legacy.cliente)).join(' · ')}</p>
                </div>
            ` : ''}
            <div class="card" style="padding:0.9rem;margin-top:0.75rem;display:flex;flex-direction:column;gap:0.7rem">
                <p class="helper-text" style="text-align:left;margin:0">Agora escolha a pasta <strong>CONTRATOS_CLIENTES_Files_</strong> que você baixou (os arquivos são achados pelo nome, não importa onde você salvou a pasta):</p>
                <input type="file" id="ctlegacy-pasta" webkitdirectory multiple>
                <div id="ctlegacy-arquivos-status" class="helper-text" style="text-align:left"></div>
                <button type="button" id="ctlegacy-enviar" class="primary-button" style="align-self:flex-start" disabled>Enviar anexos</button>
                <div id="ctlegacy-envio-log" style="font-size:0.82rem"></div>
            </div>
        `;

        resultado.querySelectorAll('.ctlegacy-ambiguo-sel').forEach((sel) => {
            sel.addEventListener('change', () => {
                const idx = Number(sel.dataset.idx);
                const item = plan[idx];
                const escolhido = item.candidatos.find((c) => String(c.id) === sel.value);
                if (escolhido) {
                    item.appRow = escolhido;
                    item.status = ctlegacyTemAnexoValido(escolhido) ? 'jaTemAnexo' : 'pronto';
                } else {
                    item.appRow = null;
                    item.status = 'ambiguo';
                }
                atualizarArquivos(lastFileMap);
            });
        });

        let lastFileMap = null;
        const pastaInput = document.getElementById('ctlegacy-pasta');
        const arquivosStatus = document.getElementById('ctlegacy-arquivos-status');
        const enviarBtn = document.getElementById('ctlegacy-enviar');

        function basename(p) { return String(p || '').split('/').pop(); }

        function atualizarArquivos(fileMap) {
            lastFileMap = fileMap;
            if (!fileMap) return;
            let prontosComArquivo = 0;
            plan.forEach((p) => {
                if (p.status !== 'pronto') { p.file = null; return; }
                const f = fileMap.get(basename(p.legacy.anexo));
                p.file = f || null;
                if (f) prontosComArquivo++;
            });
            const semArquivo = plan.filter((p) => p.status === 'pronto' && !p.file).length;
            arquivosStatus.textContent = `${fileMap.size} arquivo(s) na pasta — ${prontosComArquivo} encontrado(s) pros contratos prontos${semArquivo ? `, ${semArquivo} contrato(s) sem o arquivo nessa pasta` : ''}.`;
            enviarBtn.disabled = prontosComArquivo === 0;
            enviarBtn.textContent = prontosComArquivo ? `Enviar ${prontosComArquivo} anexo(s)` : 'Enviar anexos';
        }

        pastaInput?.addEventListener('change', () => {
            const files = Array.from(pastaInput.files || []);
            const map = new Map();
            files.forEach((f) => map.set(f.name, f));
            atualizarArquivos(map);
        });

        enviarBtn?.addEventListener('click', async () => {
            const fila = plan.filter((p) => p.status === 'pronto' && p.file);
            if (!fila.length) return;
            setSaving(true, enviarBtn, 'Enviando...');
            const log = document.getElementById('ctlegacy-envio-log');
            let ok = 0, fail = 0;
            for (const item of fila) {
                const linha = document.createElement('div');
                linha.textContent = `${item.legacy.cliente} — enviando...`;
                log.prepend(linha);
                try {
                    if (item.file.size > 4 * 1024 * 1024) throw new Error('arquivo maior que 4 MB');
                    const dataUrl = await new Promise((resolve, reject) => {
                        const fr = new FileReader();
                        fr.onload = () => resolve(fr.result);
                        fr.onerror = () => reject(new Error('falha ao ler o arquivo'));
                        fr.readAsDataURL(item.file);
                    });
                    const up = await callAPI('uploadContratoPdf', { pdf: dataUrl, cliente: item.legacy.cliente, user: state.currentUser });
                    if (up.status !== 'success' || !up.anexo) throw new Error(up.message || 'falha ao subir o arquivo');
                    const upd = await callAPI('updateContrato', { id: item.appRow.id, anexo: up.anexo, user: state.currentUser });
                    if (upd.status !== 'success') throw new Error(upd.message || 'falha ao salvar o anexo');
                    linha.textContent = `✅ ${item.legacy.cliente}`;
                    ok++;
                } catch (e) {
                    linha.textContent = `❌ ${item.legacy.cliente} — ${e.message || 'erro'}`;
                    fail++;
                }
            }
            setSaving(false, enviarBtn);
            enviarBtn.disabled = true;
            enviarBtn.textContent = 'Concluído';
            showToast(`${ok} anexado(s)${fail ? `, ${fail} falharam` : ''}.`, fail > 0 && ok === 0);
            saveCache('contratos', null);
        });
    }
}

function bindImportarTab() {
    document.getElementById('admin-hide-cnpj-btn')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        setSaving(true, btn, 'Ocultando...');
        const r = await callAPI('hideClientesCnpj', { user: state.currentUser }).catch((err) => ({ status: 'error', message: err.message }));
        setSaving(false, btn);
        if (r && r.status === 'success') showToast('Coluna CNPJ/CPF ocultada na planilha.');
        else showToast((r && r.message) || 'Não foi possível ocultar a coluna.', true);
    });

    const entidadeSel = document.getElementById('import-entidade');
    const fileInput = document.getElementById('import-file');
    const analisarBtn = document.getElementById('import-analisar');
    const resultado = document.getElementById('import-resultado');
    if (!entidadeSel || !fileInput || !analisarBtn || !resultado) return;

    // Guarda o conteúdo do arquivo já no formato que o servidor espera:
    // { csvText } pra CSV, { xlsxBase64 } pra Excel. Assim o "Confirmar"
    // reenvia sem precisar reler o arquivo.
    let fileData = null;
    let lastAnalise = null;
    const cfg = () => IMPORT_ENTIDADES[entidadeSel.value] || IMPORT_ENTIDADES['visitas-ativas'];

    entidadeSel.addEventListener('change', () => { resultado.innerHTML = ''; });

    fileInput.addEventListener('change', () => {
        resultado.innerHTML = '';
        fileData = null;
        analisarBtn.disabled = true;
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        // .xlsb/.xlsm/.ods ainda não têm leitor no backend — só .xlsx, .xls
        // (antigo, binário) e .csv.
        if (/\.(xlsb|xlsm|ods)$/i.test(file.name)) {
            resultado.innerHTML = `<p class="error-message">Formato <strong>${escapeHtml(file.name.split('.').pop().toUpperCase())}</strong> não suportado. No Excel, use <strong>Salvar Como → "Pasta de Trabalho do Excel (*.xlsx)"</strong> ou <strong>"CSV UTF-8"</strong> e envie esse arquivo.</p>`;
            fileInput.value = '';
            return;
        }
        const isXlsx = /\.xlsx$/i.test(file.name) ||
            file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        const isXlsLegacy = !isXlsx && (/\.xls$/i.test(file.name) || file.type === 'application/vnd.ms-excel');
        const isBinary = isXlsx || isXlsLegacy;
        const reader = new FileReader();
        reader.onload = () => {
            if (isXlsx) {
                fileData = { xlsxBase64: arrayBufferToBase64(reader.result) };
                analisarBtn.disabled = false;
            } else if (isXlsLegacy) {
                fileData = { xlsBase64: arrayBufferToBase64(reader.result) };
                analisarBtn.disabled = false;
            } else {
                const text = String(reader.result || '');
                fileData = { csvText: text };
                analisarBtn.disabled = !text.trim();
            }
        };
        reader.onerror = () => {
            fileData = null;
            analisarBtn.disabled = true;
            resultado.innerHTML = `<p class="error-message">Não foi possível ler o arquivo.</p>`;
        };
        if (isBinary) reader.readAsArrayBuffer(file);
        else reader.readAsText(file, 'UTF-8');
    });

    analisarBtn.addEventListener('click', async () => {
        if (!fileData) return;
        const { action, extra } = cfg();
        setSaving(true, analisarBtn, 'Analisando...');
        resultado.innerHTML = '';
        const res = await callAPI(action, { user: state.currentUser, ...extra, ...fileData, dryRun: true });
        setSaving(false, analisarBtn);
        if (res.status !== 'success') {
            resultado.innerHTML = `<p class="error-message">${escapeHtml(res.message || 'Erro ao analisar o arquivo.')}</p>`;
            return;
        }
        renderImportAnalise(res);
    });

    function renderImportAnalise(res) {
        lastAnalise = res;
        const label = cfg().label;
        const r = res.resumo || {};
        const naoRec = res.vendedoresNaoReconhecidos || [];
        const semVend = res.clientesSemVendedor || [];
        const optionsHtml = [
            '<option value="__IGNORAR__">— deixar sem vendedor —</option>',
            '<option value="__DESCARTAR__">— desconsiderar (não importar) —</option>'
        ]
            .concat((res.vendedoresApp || []).map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`))
            .join('');

        const linhas = res.linhas || [];
        const perLinha = linhas.length > 0 && !res.linhasTruncadas;
        const vendDatalist = `<datalist id="import-vend-dl">${(res.vendedoresApp || []).map((n) => `<option value="${escapeHtml(n)}"></option>`).join('')}</datalist>`;
        const potenciais = res.potenciaisCliente || [];
        const cidades = res.cidadesApp || [];
        const cidadeDatalist = `<datalist id="import-cidade-dl">${cidades.map((c) => `<option value="${escapeHtml(c)}"></option>`).join('')}</datalist>`;
        const listOptions = (arr, sel) => ['<option value="">—</option>']
            .concat(arr.map((p) => `<option value="${escapeHtml(p)}"${String(p).toLowerCase() === String(sel || '').toLowerCase() ? ' selected' : ''}>${escapeHtml(p)}</option>`))
            .join('');
        const focoOptions = (sel) => listOptions(potenciais, sel);

        const cm = res.colunasMapeadas || {};
        const cmRows = Object.keys(cm).map((k) => `
            <tr>
                <td style="padding:0.15rem 0.6rem 0.15rem 0;color:var(--text-muted-strong)">${escapeHtml(k)}</td>
                <td style="padding:0.15rem 0">${cm[k]
                    ? escapeHtml(cm[k])
                    : '<span style="color:var(--danger)">não encontrada</span>'}</td>
            </tr>`).join('');

        resultado.innerHTML = `
            <div class="card" style="padding:0.9rem;margin-top:0.85rem;background:var(--bg)">
                <p style="margin:0 0 0.3rem"><strong>${r.novas || 0}</strong> ${label}(s) novo(s)</p>
                ${r.atualizadas ? `<p style="margin:0 0 0.3rem"><strong>${r.atualizadas}</strong> ${label}(s) a atualizar</p>` : ''}
                ${r.puladas ? `<p style="margin:0 0 0.3rem"><strong>${r.puladas}</strong> já existente(s) — serão puladas</p>` : ''}
                ${r.puladasDuplicadas ? `<p style="margin:0 0 0.3rem"><strong>${r.puladasDuplicadas}</strong> duplicada(s) por conteúdo (mesmo cliente, cidade, foco, data e vendedor, com Id diferente) — serão puladas</p>` : ''}
                ${r.descartadas ? `<p style="margin:0 0 0.3rem"><strong>${r.descartadas}</strong> linha(s) desconsiderada(s) na sua escolha de vendedor</p>` : ''}
                <p style="margin:0">${r.ignoradas || 0} linha(s) sem identificação — ignoradas</p>
            </div>
            ${cmRows ? `
                <div class="card" style="padding:0.9rem;margin-top:0.75rem">
                    <p class="helper-text" style="text-align:left;margin:0 0 0.5rem">Colunas reconhecidas no arquivo:</p>
                    <table style="font-size:0.82rem;border-collapse:collapse"><tbody>${cmRows}</tbody></table>
                    <p class="helper-text" style="text-align:left;margin:0.5rem 0 0">
                        Alguma "não encontrada" que deveria existir? Me passa o nome exato dessa coluna no seu arquivo.
                    </p>
                </div>
            ` : ''}
            ${perLinha ? `
                <div class="card" style="padding:0.9rem;margin-top:0.75rem">
                    <p class="helper-text" style="text-align:left;margin:0 0 0.6rem">
                        Marque as linhas (coluna da esquerda) e use "Aplicar" — vale só pras marcadas.
                        Sem nenhuma marcada, aplica a todas.
                    </p>
                    <div class="import-rows-bulk">
                        <span>Vendedor:</span>
                        <input type="text" id="import-bulk-vend" list="import-vend-dl" placeholder="Nome do vendedor">
                        <button type="button" class="mini-button" id="import-bulk-apply">Aplicar</button>
                    </div>
                    <div class="import-rows-bulk">
                        <span>Potencial:</span>
                        <select id="import-bulk-foco">${focoOptions('')}</select>
                        <button type="button" class="mini-button" id="import-bulk-foco-apply">Aplicar</button>
                    </div>
                    <div class="import-rows-bulk">
                        <span>Cidade:</span>
                        <input type="text" id="import-bulk-cidade" list="import-cidade-dl" placeholder="Cidade">
                        <button type="button" class="mini-button" id="import-bulk-cidade-apply">Aplicar</button>
                    </div>
                    <div class="import-rows-bulk">
                        <span>Marcadas:</span>
                        <button type="button" class="mini-button" id="import-bulk-skip">Não importar</button>
                        <button type="button" class="mini-button" id="import-bulk-unskip">Importar</button>
                    </div>
                    <div class="import-rows-wrap">
                        <table class="import-rows">
                            <thead><tr>
                                <th class="ir-check"><input type="checkbox" id="il-check-all" aria-label="Marcar todas"></th>
                                <th>Data</th><th>Vendedor</th><th>Cliente</th><th>Produtos</th><th>Foco</th><th>Potencial do Cliente</th><th>Cidade</th><th></th>
                            </tr></thead>
                            <tbody>
                                ${linhas.map((l) => `
                                <tr data-linha-row="${l.n}">
                                    <td class="ir-check"><input type="checkbox" class="il-check" aria-label="Marcar linha"></td>
                                    <td class="ir-data">${escapeHtml(l.data || '')}</td>
                                    <td><input type="text" class="il-vend" list="import-vend-dl" value="${escapeHtml(l.vendedorSugerido || l.vendedorArquivo || '')}" placeholder="—"></td>
                                    <td>${escapeHtml(l.cliente || '')}</td>
                                    <td><input type="text" class="il-produtos" value="${escapeHtml(l.produtos || '')}" placeholder="—"></td>
                                    <td>${escapeHtml(l.foco || '')}</td>
                                    <td><select class="il-foco">${focoOptions(l.foco)}</select></td>
                                    <td><input type="text" class="il-cidade" list="import-cidade-dl" value="${escapeHtml(l.cidade || '')}" placeholder="—"></td>
                                    <td><button type="button" class="il-skip mini-button">Não importar</button></td>
                                </tr>`).join('')}
                            </tbody>
                        </table>
                    </div>
                    ${vendDatalist}
                    ${cidadeDatalist}
                </div>
            ` : `
                ${naoRec.length ? `
                    <div class="card" style="padding:0.9rem;margin-top:0.75rem">
                        <p class="helper-text" style="text-align:left;margin:0 0 0.7rem">
                            ${naoRec.length} vendedor(es) do arquivo não bateram com o cadastro. Diga quem é cada um
                            (fica salvo pro próximo import):
                        </p>
                        <div class="import-vend-map">
                            ${naoRec.map((v) => `
                                <div class="import-vend-row">
                                    <span class="import-vend-name">${escapeHtml(v.nome)}<em>${v.linhas} linha(s)</em></span>
                                    <select data-de="${escapeHtml(v.nome)}">${optionsHtml}</select>
                                </div>
                            `).join('')}
                        </div>
                    </div>
                ` : ''}
                ${semVend.length ? `
                    <div class="card" style="padding:0.9rem;margin-top:0.75rem">
                        <p class="helper-text" style="text-align:left;margin:0 0 0.7rem">
                            ${semVend.length} cliente(s) sem vendedor no arquivo. Escolha o vendedor de cada um
                            (as linhas herdam a gerência desse vendedor):
                        </p>
                        <div class="import-vend-map">
                            ${semVend.map((c) => `
                                <div class="import-vend-row">
                                    <span class="import-vend-name">${escapeHtml(c.cliente)}<em>${c.linhas} linha(s)</em></span>
                                    <select data-cli="${escapeHtml(c.cliente)}">${optionsHtml}</select>
                                </div>
                            `).join('')}
                        </div>
                    </div>
                ` : ''}
            `}
            <button type="button" id="import-confirmar" class="primary-button" style="margin-top:0.85rem">
                Confirmar importação
            </button>
        `;
        document.getElementById('import-confirmar').addEventListener('click', confirmarImport);

        const setRowSkipped = (tr, skipped) => {
            tr.classList.toggle('is-skipped', skipped);
            const b = tr.querySelector('.il-skip');
            if (b) b.textContent = skipped ? 'Importar' : 'Não importar';
            const v = tr.querySelector('.il-vend');
            if (v) v.disabled = skipped;
        };
        resultado.querySelectorAll('.il-skip').forEach((btn) => {
            btn.addEventListener('click', () => {
                const tr = btn.closest('[data-linha-row]');
                setRowSkipped(tr, !tr.classList.contains('is-skipped'));
            });
        });

        // Alvo dos botões "Aplicar": linhas marcadas; se nenhuma marcada, todas
        // as que ainda vão ser importadas.
        const alvoRows = () => {
            const marcadas = Array.from(resultado.querySelectorAll('tr[data-linha-row] .il-check:checked'))
                .map((c) => c.closest('[data-linha-row]'));
            if (marcadas.length) return marcadas;
            return Array.from(resultado.querySelectorAll('tr[data-linha-row]:not(.is-skipped)'));
        };

        document.getElementById('il-check-all')?.addEventListener('change', (e) => {
            resultado.querySelectorAll('tr[data-linha-row] .il-check').forEach((c) => { c.checked = e.target.checked; });
        });
        document.getElementById('import-bulk-apply')?.addEventListener('click', () => {
            const v = document.getElementById('import-bulk-vend').value.trim();
            alvoRows().forEach((tr) => { const el = tr.querySelector('.il-vend'); if (el) el.value = v; });
        });
        document.getElementById('import-bulk-foco-apply')?.addEventListener('click', () => {
            const v = document.getElementById('import-bulk-foco').value;
            alvoRows().forEach((tr) => { const el = tr.querySelector('.il-foco'); if (el) el.value = v; });
        });
        document.getElementById('import-bulk-cidade-apply')?.addEventListener('click', () => {
            const v = document.getElementById('import-bulk-cidade').value;
            alvoRows().forEach((tr) => { const el = tr.querySelector('.il-cidade'); if (el) el.value = v; });
        });
        document.getElementById('import-bulk-skip')?.addEventListener('click', () => {
            const marcadas = Array.from(resultado.querySelectorAll('tr[data-linha-row] .il-check:checked')).map((c) => c.closest('[data-linha-row]'));
            (marcadas.length ? marcadas : Array.from(resultado.querySelectorAll('tr[data-linha-row]'))).forEach((tr) => setRowSkipped(tr, true));
        });
        document.getElementById('import-bulk-unskip')?.addEventListener('click', () => {
            const marcadas = Array.from(resultado.querySelectorAll('tr[data-linha-row] .il-check:checked')).map((c) => c.closest('[data-linha-row]'));
            (marcadas.length ? marcadas : Array.from(resultado.querySelectorAll('tr[data-linha-row]'))).forEach((tr) => setRowSkipped(tr, false));
        });
    }

    async function confirmarImport() {
        const btn = document.getElementById('import-confirmar');
        const { action, extra, label } = cfg();
        const vendedorMap = {};
        const clienteVendedorMap = {};
        const linhaMap = {};
        resultado.querySelectorAll('.import-vend-row select').forEach((sel) => {
            if (sel.dataset.de !== undefined) vendedorMap[sel.dataset.de] = sel.value;
            if (sel.dataset.cli !== undefined) clienteVendedorMap[sel.dataset.cli] = sel.value;
        });
        const linhaFocoMap = {};
        const linhaCidadeMap = {};
        const linhaProdutosMap = {};
        const rowsPerLinha = Array.from(resultado.querySelectorAll('tr[data-linha-row]'));
        rowsPerLinha.forEach((tr) => {
            const n = tr.dataset.linhaRow;
            const foco = tr.querySelector('.il-foco')?.value || '';
            if (foco) linhaFocoMap[n] = foco;
            const cidade = (tr.querySelector('.il-cidade')?.value || '').trim();
            if (cidade) linhaCidadeMap[n] = cidade;
            const produtos = (tr.querySelector('.il-produtos')?.value || '').trim();
            if (produtos) linhaProdutosMap[n] = produtos;
            if (tr.classList.contains('is-skipped')) { linhaMap[n] = '__DESCARTAR__'; return; }
            const v = (tr.querySelector('.il-vend').value || '').trim();
            linhaMap[n] = v || '__IGNORAR__';
        });

        // Não envia se alguma linha que vai ser importada está sem vendedor
        // válido, sem cidade ou sem potencial. (Marque "Não importar" ou preencha.)
        if (rowsPerLinha.length) {
            const vendSet = new Set((lastAnalise?.vendedoresApp || []).map((x) => x.trim().toLowerCase()));
            let invalidas = 0;
            let primeira = null;
            rowsPerLinha.forEach((tr) => {
                tr.classList.remove('row-invalid');
                if (tr.classList.contains('is-skipped')) return;
                const vend = (tr.querySelector('.il-vend').value || '').trim();
                const cidade = (tr.querySelector('.il-cidade')?.value || '').trim();
                const foco = tr.querySelector('.il-foco')?.value || '';
                const ok = vendSet.has(vend.toLowerCase()) && cidade && foco;
                if (!ok) {
                    tr.classList.add('row-invalid');
                    invalidas++;
                    if (!primeira) primeira = tr;
                }
            });
            if (invalidas) {
                showToast(`${invalidas} linha(s) sem vendedor da lista, cidade ou potencial. Preencha ou marque "Não importar".`, true);
                primeira?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                return;
            }
        }

        setSaving(true, btn, 'Importando...');
        const res = await callAPI(action, { user: state.currentUser, ...extra, ...fileData, dryRun: false, vendedorMap, clienteVendedorMap, linhaMap, linhaFocoMap, linhaCidadeMap, linhaProdutosMap });
        setSaving(false, btn);
        if (res.status !== 'success') {
            resultado.insertAdjacentHTML('beforeend', `<p class="error-message">${escapeHtml(res.message || 'Erro ao importar.')}</p>`);
            return;
        }
        const r = res.resumo || {};
        resultado.innerHTML = `
            <div class="card" style="padding:0.9rem;margin-top:0.85rem;background:var(--bg)">
                <p style="margin:0 0 0.3rem">✅ <strong>${r.novas || 0}</strong> ${label}(s) novo(s)${r.atualizadas ? ` · <strong>${r.atualizadas}</strong> atualizado(s)` : ''}</p>
                <p style="margin:0">${r.puladas || 0} pulada(s) · ${r.puladasDuplicadas || 0} duplicada(s) · ${r.descartadas || 0} desconsiderada(s) · ${r.ignoradas || 0} ignorada(s)</p>
            </div>
        `;
        showToast('Importação concluída.');
        fileInput.value = '';
        fileData = null;
        analisarBtn.disabled = true;
    }
}

// ArrayBuffer → base64, em blocos pra não estourar a pilha com
// String.fromCharCode em arquivo grande.
function arrayBufferToBase64(ab) {
    const bytes = new Uint8Array(ab);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
}


export async function getAdminData() {
    try {
        return await callAPI('getAdminData', { user: state.currentUser });
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}


export async function saveUser(payload) {
    try {
        return await callAPI('saveUser', { ...payload, user: state.currentUser });
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}


export async function saveLookupList(payload) {
    try {
        state.formData = null;
        const result = await callAPI('saveLookupList', { ...payload, user: state.currentUser });
        if (result && result.status === 'success') {
            const _email = (state.currentUser && state.currentUser.email) || '';
            try { localStorage.removeItem('apv_fd3_' + _email); } catch(e) {}
            try { localStorage.removeItem('apv_fdv_' + _email); } catch(e) {}
        }
        return result;
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}


export async function getEmailConfig() {
    try {
        return await callAPI('getEmailConfig', { user: state.currentUser });
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}


export async function saveEmailConfig(config) {
    try {
        const r = await callAPI('saveEmailConfig', { config, user: state.currentUser });
        if (r && r.status === 'success') document.dispatchEvent(new CustomEvent('cfg-salvo'));
        return r;
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}


export function renderLookupEditor(title, key, values = []) {
    const lista = (values || []).map((v) => String(v).trim()).filter(Boolean);
    const dups = gruposDuplicados(lista);
    return `
        <div class="lk-card card" data-lk="${key}" data-lk-titulo="${escapeHtml(title)}">
            <button type="button" class="lk-head" data-lk-toggle aria-expanded="false">
                <span class="lk-nome">${escapeHtml(title)}</span>
                <span class="lk-count" data-lk-count>${lista.length} ${lista.length === 1 ? 'item' : 'itens'}</span>
                ${dups.length ? `<span class="lk-dup-badge" title="Itens repetidos (maiúscula/acento/espaço)">${dups.length} repetido${dups.length > 1 ? 's' : ''}</span>` : ''}
                <span class="lk-chev" aria-hidden="true">▾</span>
            </button>
            <div class="lk-body" hidden>
                <div class="lk-tools">
                    <input type="search" class="lk-busca" placeholder="Buscar em ${escapeHtml(title.toLowerCase())}..." aria-label="Buscar em ${escapeHtml(title)}">
                    <span class="lk-mostrando" data-lk-mostrando></span>
                </div>
                <ul class="lk-itens" data-lk-itens></ul>
                <textarea id="lookup-${key}" class="lk-texto" rows="8" hidden>${escapeHtml(lista.join('\n'))}</textarea>
                <div class="lk-add">
                    <input type="text" class="lk-novo" placeholder="Novo item" aria-label="Novo item em ${escapeHtml(title)}">
                    <button type="button" class="mini-button" data-lk-add>Adicionar</button>
                </div>
                <div class="lk-foot">
                    <button type="button" class="text-link" data-lk-dedup>Revisar repetidos</button>
                    <button type="button" class="text-link" data-lk-modo>Editar como texto</button>
                    <span class="lk-dirty" data-lk-dirty hidden>● Não salvo</span>
                    <button type="button" class="primary-button lk-salvar" data-lookup-key="${key}">Salvar lista</button>
                </div>
            </div>
        </div>
    `;
}

// Chave pra achar repetidos: ignora maiúscula/minúscula, acento e espaços sobrando.
function chaveLista(v) {
    return String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}
function gruposDuplicados(lista) {
    const m = new Map();
    lista.forEach((v, i) => { const k = chaveLista(v); if (!k) return; if (!m.has(k)) m.set(k, []); m.get(k).push({ v, i }); });
    return [...m.values()].filter((g) => g.length > 1);
}

function modalRevisao({ titulo, corpoHtml, botao, aoConfirmar }) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card lk-modal" role="dialog" aria-modal="true">
            <h3>${escapeHtml(titulo)}</h3>
            <div class="lk-modal-corpo">${corpoHtml}</div>
            <div class="lk-modal-acoes">
                <button type="button" class="secondary-button" data-x>Cancelar</button>
                <button type="button" class="primary-button" data-ok>${escapeHtml(botao)}</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    const fechar = () => overlay.remove();
    overlay.addEventListener('click', (e) => { if (e.target === overlay) fechar(); });
    overlay.querySelector('[data-x]').addEventListener('click', fechar);
    overlay.querySelector('[data-ok]').addEventListener('click', async (e) => {
        const ok = await aoConfirmar(overlay, e.currentTarget);
        if (ok !== false) fechar();
    });
    return overlay;
}

// Listas de apoio: cartão recolhido (nome + contagem) que abre com busca,
// itens, adicionar, remover (marca e só tira ao salvar, com revisão),
// "Editar como texto" (o modo antigo) e revisão de repetidos.
function ligarListas(data) {
    document.querySelectorAll('.lk-card').forEach((card) => {
        const key = card.dataset.lk;
        const titulo = card.dataset.lkTitulo;
        const original = ((data.lookups && data.lookups[key]) || []).map((v) => String(v).trim()).filter(Boolean);
        let itens = original.map((v) => ({ v, removido: false, novo: false }));
        let modoTexto = false;
        const ul = card.querySelector('[data-lk-itens]');
        const busca = card.querySelector('.lk-busca');
        const texto = card.querySelector('.lk-texto');
        const ativos = () => itens.filter((x) => !x.removido).map((x) => x.v);

        const desenhar = () => {
            const q = chaveLista(busca.value);
            const vis = itens.map((x, i) => ({ ...x, i })).filter((x) => !q || chaveLista(x.v).includes(q));
            ul.innerHTML = vis.length ? vis.map((x) => `
                <li class="lk-item${x.removido ? ' is-removido' : ''}${x.novo ? ' is-novo' : ''}">
                    <span>${escapeHtml(x.v)}</span>
                    <button type="button" class="lk-item-btn" data-lk-rm="${x.i}" title="${x.removido ? 'Desfazer' : 'Remover'}" aria-label="${x.removido ? 'Desfazer remoção de' : 'Remover'} ${escapeHtml(x.v)}">${x.removido ? '↺' : '✕'}</button>
                </li>`).join('') : '<li class="lk-item lk-item-vazio">Nada encontrado.</li>';
            const total = ativos().length;
            card.querySelector('[data-lk-mostrando]').textContent = q ? `${vis.length} de ${itens.length} linhas` : `${itens.length} linhas`;
            card.querySelector('[data-lk-count]').textContent = `${total} ${total === 1 ? 'item' : 'itens'}`;
            const sujo = ativos().join('\n') !== original.join('\n');
            card.querySelector('[data-lk-dirty]').hidden = !sujo;
            const nd = gruposDuplicados(ativos()).length;
            const bd = card.querySelector('[data-lk-dedup]');
            bd.textContent = nd ? `Revisar repetidos (${nd})` : 'Sem repetidos';
            bd.disabled = !nd;
        };

        card.querySelector('[data-lk-toggle]').addEventListener('click', (e) => {
            const body = card.querySelector('.lk-body');
            body.hidden = !body.hidden;
            e.currentTarget.setAttribute('aria-expanded', String(!body.hidden));
            card.classList.toggle('is-open', !body.hidden);
            if (!body.hidden) { desenhar(); busca.focus({ preventScroll: true }); }
        });
        busca.addEventListener('input', desenhar);
        ul.addEventListener('click', (e) => {
            const b = e.target.closest('[data-lk-rm]');
            if (!b) return;
            const it = itens[Number(b.dataset.lkRm)];
            if (it.novo) itens.splice(Number(b.dataset.lkRm), 1); else it.removido = !it.removido;
            desenhar();
        });
        const adicionar = () => {
            const inp = card.querySelector('.lk-novo');
            const v = inp.value.trim();
            if (!v) return;
            const ja = itens.find((x) => !x.removido && chaveLista(x.v) === chaveLista(v));
            if (ja) { showToast(`"${ja.v}" já está na lista.`, true); return; }
            itens.push({ v, removido: false, novo: true });
            inp.value = '';
            busca.value = '';
            desenhar();
        };
        card.querySelector('[data-lk-add]').addEventListener('click', adicionar);
        card.querySelector('.lk-novo').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); adicionar(); } });

        card.querySelector('[data-lk-modo]').addEventListener('click', (e) => {
            modoTexto = !modoTexto;
            if (modoTexto) {
                texto.value = ativos().join('\n');
            } else {
                const linhas = texto.value.split('\n').map((x) => x.trim()).filter(Boolean);
                const setOrig = new Set(original);
                const setNovo = new Set(linhas);
                itens = [...linhas.map((v) => ({ v, removido: false, novo: !setOrig.has(v) })),
                    ...original.filter((v) => !setNovo.has(v)).map((v) => ({ v, removido: true, novo: false }))];
            }
            texto.hidden = !modoTexto;
            ul.hidden = modoTexto;
            card.querySelector('.lk-tools').hidden = modoTexto;
            card.querySelector('.lk-add').hidden = modoTexto;
            e.currentTarget.textContent = modoTexto ? 'Voltar para a lista' : 'Editar como texto';
            if (!modoTexto) desenhar();
        });

        card.querySelector('[data-lk-dedup]').addEventListener('click', () => {
            const grupos = gruposDuplicados(ativos());
            if (!grupos.length) return;
            modalRevisao({
                titulo: `Repetidos em ${titulo}`,
                botao: 'Aplicar na lista',
                corpoHtml: `
                    <p class="helper-text" style="text-align:left;margin:0 0 0.6rem">Escolha qual grafia fica. As outras saem só desta lista — visitas e registros antigos continuam com o texto que já têm. Nada é salvo até você tocar em "Salvar lista".</p>
                    ${grupos.map((g, gi) => `
                        <fieldset class="lk-grupo">
                            ${g.map((x, xi) => `<label><input type="radio" name="lk-g${gi}" value="${escapeHtml(x.v)}" ${xi === 0 ? 'checked' : ''}> ${escapeHtml(x.v)}</label>`).join('')}
                        </fieldset>`).join('')}`,
                aoConfirmar: (ov) => {
                    grupos.forEach((g, gi) => {
                        const fica = ov.querySelector(`input[name="lk-g${gi}"]:checked`)?.value;
                        let manteve = false;
                        itens.forEach((it) => {
                            if (it.removido || chaveLista(it.v) !== chaveLista(fica)) return;
                            if (it.v === fica && !manteve) { manteve = true; return; }
                            it.removido = true;
                        });
                    });
                    desenhar();
                    showToast('Repetidos marcados. Confira e toque em "Salvar lista".');
                }
            });
        });

        card.querySelector('[data-lookup-key]').addEventListener('click', () => {
            if (modoTexto) card.querySelector('[data-lk-modo]').click();
            const novos = ativos();
            const setNovos = new Set(novos);
            const setOrig = new Set(original);
            const add = novos.filter((v) => !setOrig.has(v));
            const rem = original.filter((v) => !setNovos.has(v));
            if (!add.length && !rem.length && novos.join('\n') === original.join('\n')) { showToast('Nenhuma alteração nesta lista.'); return; }
            const li = (arr) => arr.slice(0, 30).map((v) => `<li>${escapeHtml(v)}</li>`).join('') + (arr.length > 30 ? `<li>… e mais ${arr.length - 30}</li>` : '');
            modalRevisao({
                titulo: `Salvar ${titulo}?`,
                botao: 'Salvar lista',
                corpoHtml: `
                    ${add.length ? `<p class="lk-rev-t lk-rev-add">+ ${add.length} adicionado(s)</p><ul class="lk-rev">${li(add)}</ul>` : ''}
                    ${rem.length ? `<p class="lk-rev-t lk-rev-rem">− ${rem.length} removido(s) da lista</p><ul class="lk-rev">${li(rem)}</ul>` : ''}
                    ${!add.length && !rem.length ? '<p class="helper-text" style="text-align:left">Só a ordem mudou.</p>' : ''}
                    <p class="helper-text" style="text-align:left;margin:0.5rem 0 0">Registros antigos que usam um item removido não mudam.</p>`,
                aoConfirmar: async (_ov, btn) => {
                    setSaving(true, btn, 'Salvando...');
                    const result = await saveLookupList({ key, values: novos });
                    if (result.status === 'success') { showToast(`${titulo}: lista salva.`); await renderAdminPage(); return true; }
                    showToast(result.message || 'Não foi possível salvar.', true);
                    setSaving(false, btn);
                    return false;
                }
            });
        });
    });
}
