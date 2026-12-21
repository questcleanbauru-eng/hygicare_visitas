import { state, navigateTo, navegacaoAtiva } from '../app.js';
import { callAPI } from '../api.js';
import { escapeHtml, parseDisplayDate, formatDateForDisplay } from '../utils/format.js';
import { initializeSearchableInput, showToast, loadingState, setSaving, inlineLoading } from '../utils/dom.js';
import { ensureStyles } from '../utils/ui.js';
import { BRAZIL_MAP_SIZE, BRAZIL_OUTLINE_PATH, BRAZIL_STATE_PATHS, projectLatLng } from '../data/brazilOutline.js';
// Leaflet + leaflet.markercluster (~200kb+ dos ~270kb desse chunk) só são
// usados dentro de renderEmpresaMapa, que só roda com
// RADAR_EMPRESA_MAP_ENABLED=true (desligado no momento) — importar direto
// aqui em cima fazia esse peso todo baixar/rodar em TODA abertura do Radar,
// mesmo sem o mapa nunca aparecer. Import dinâmico (ver renderEmpresaMapa)
// joga isso pra um chunk separado, que só é buscado se/quando o mapa for
// religado.

// Chave client-side da MapTiler (conta gratuita do usuário, sem cartão —
// 100k carregamentos/mês grátis). Não é segredo de servidor: chave de mapa
// como essa é sempre exposta no bundle do navegador (mesmo padrão de
// Google Maps/Mapbox) — a proteção de verdade é restringir por domínio no
// painel da MapTiler, não esconder a chave.
const MAPTILER_KEY = 'VtkcETe0JVg8xihIDpTt';

const STATUS_HEX = {
    buscado: '#166534',
    ja_atendido: '#1d4ed8',
    recusado: '#991b1b',
    prospeccao_agendada: '#b45309'
};

const STATUS_LABELS = {
    buscado: 'Nunca contatado',
    ja_atendido: 'Já é cliente',
    recusado: 'Recusou',
    prospeccao_agendada: 'Prospecção agendada'
};

const STATUS_CLASSES = {
    buscado: 'status-pill radar-status-buscado',
    ja_atendido: 'status-pill radar-status-atendido',
    recusado: 'status-pill radar-status-recusado',
    prospeccao_agendada: 'status-pill radar-status-agendada'
};

// Prioriza quem nunca foi contatado — é literalmente o objetivo do Radar.
// Usado pra ordenar a lista (renderClienteCards) e pra escolher a cor de
// um cluster de pins no mapa por empresa (status "mais prioritário" entre
// os que estão no mesmo ponto).
const STATUS_PRIORITY = { buscado: 0, prospeccao_agendada: 1, recusado: 2, ja_atendido: 3 };

// Ícone de cada chip do filtro de status (aba Buscar) — ver renderStatusChips,
// que monta os chips com a contagem de empresas de cada status já embutida
// (antes era um texto separado, buildStatusResumo).
const STATUS_CHIP_ICON = {
    buscado: '🟢',
    ja_atendido: '🔵',
    recusado: '🔴',
    prospeccao_agendada: '🟠'
};

// Desativado a pedido do usuário (layout não convenceu mesmo depois de
// corrigir tamanho de pin e filtrar pra cidade escolhida — ver commits
// anteriores). Código do mapa continua intacto abaixo, só não é chamado;
// pra reativar, basta voltar isso pra `true`.
const RADAR_MAP_ENABLED = false;

// Desativado de novo (temporário) — achamos CNPJ com zero à esquerda
// perdido fazendo a geocodificação consultar a empresa ERRADA na CNPJá
// (endereço/pin de outra empresa qualquer). Corrigido o código (ver
// corrigirCnpjsComZeroPerdido no .gs), mas os dados JÁ geocodificados
// errado ainda precisam ser resetados e reprocessados antes do mapa
// voltar a ser confiável. Reativar assim que os dados estiverem limpos.
const RADAR_EMPRESA_MAP_ENABLED = false;

let activeRadarTab = 'buscar';
let _radarAdminMenuOutsideClick = null; // ver bindRadarPage — fecha-ao-clicar-fora do menu "⚙️ Admin"

// Base inteira de empresas (todas as cidades acessíveis, já filtradas por
// acesso no servidor) — carregada 1x só, na abertura da tela (ver
// renderRadarPage), não a cada troca de aba/cidade/filtro como antes.
// Buscar/Histórico/Meus Clientes e o resumo de geocodificação da aba
// Configurações agora só filtram esse array em memória, sem chamada nova
// ao servidor. Ações do próprio usuário (reservar, marcar status, etc.)
// mutam os objetos aqui dentro na hora — como Buscar/Histórico derivam
// desse mesmo array via .filter() (que preserva a referência dos objetos,
// não copia), a mudança aparece em qualquer lugar que já mostrava aquela
// empresa, sem precisar recarregar nada. null até a primeira carga
// terminar; nunca mais recarregado sozinho depois disso — só se o usuário
// sair da tela do Radar e voltar (reabre a tela = nova carga).
//
// A busca em si roda em SEGUNDO PLANO (ver carregarTodasEmpresas) — a tela
// (cabeçalho, abas, seletor de cidade) aparece na hora, igual as outras
// páginas do app; só quem realmente precisa da lista de empresas (escolher
// uma cidade, abrir Histórico/Meus Clientes) espera essa promise resolver,
// e só na primeira vez (chamadas seguintes reaproveitam a mesma promise já
// resolvida, sem esperar de novo). Antes disso existir, a tela inteira
// ficava presa atrás de "Carregando tela do Radar..." até a base inteira
// (milhares de linhas) voltar do servidor — bem mais lento que abrir
// qualquer outra página do app.
let todasEmpresas = null;
let todasEmpresasPromise = null;
let cidadesDisponiveis = []; // idem — carregada 1x, reaproveitada pela aba Buscar

function carregarTodasEmpresas() {
    if (!todasEmpresasPromise) {
        todasEmpresasPromise = callAPI('getRadarClientes', { user: state.currentUser, scope: 'all' })
            .then((result) => {
                if (result.status !== 'success') {
                    showToast(result.message || 'Erro ao carregar empresas do Radar.', true);
                }
                todasEmpresas = result.status === 'success' ? (result.clientes || []) : [];
                return todasEmpresas;
            })
            .catch((e) => {
                showToast('Erro ao carregar empresas do Radar: ' + (e.message || 'falha de conexão'), true);
                todasEmpresas = [];
                return todasEmpresas;
            });
    }
    return todasEmpresasPromise;
}

// Cidade atualmente selecionada na aba Buscar + lista filtrada resultante
// (derivada de todasEmpresas, ver selectCidade).
let currentClientes = [];
let currentCidade = null; // { cidade, uf, lat, lng } selecionado na aba Buscar
let mapApi = null; // API do mapa (ver renderCidadeMapa) — atualiza pins/zoom a partir daqui e de renderRadarResults
let empresaMapInstance = null; // instância Leaflet do mapa por empresa (ver renderEmpresaMapa) — precisa de .remove() explícito antes de recriar

// Aba Histórico: por padrão mostra a mesma cidade selecionada na aba
// Buscar — não é mais por causa de custo de rede (todasEmpresas já tem
// tudo), é só pra não desenhar milhares de cards de uma vez no celular;
// "Ver todas as cidades" ainda existe por esse motivo de renderização.
let historicoScopeAll = false;
let historicoLoaded = false;

// Abas Acessos/Panorama (relatórios que cruzam com outras abas — Vendedores,
// RadarAcessos — não dá pra montar só com todasEmpresas) continuam
// carregando do servidor 1x na primeira vez que a aba é aberta.
let acessosLoaded = false;
let panoramaLoaded = false;
let cidadesAdminLoaded = false;

function cidadeLabel(c) {
    return c.uf ? `${c.cidade} - ${c.uf}` : c.cidade;
}

// Iniciais pro avatar do cartão de empresa (renderClienteCards) — primeira
// letra da primeira e da última palavra do nome ("Hospital Santa Clara" →
// "HC"), ou as 2 primeiras letras quando é uma palavra só.
function iniciais(nome) {
    const partes = String(nome || '').trim().split(/\s+/).filter(Boolean);
    if (!partes.length) return '?';
    if (partes.length === 1) return partes[0].slice(0, 2).toUpperCase();
    return (partes[0][0] + partes[partes.length - 1][0]).toUpperCase();
}

// Data mais recente de DataBusca entre as empresas — devolve a própria
// string já formatada (DD/MM/AAAA, como vem do backend), não precisa
// reformatar a partir do Date, só usa ele pra achar a maior data.
function maisRecenteDataBusca(clientes) {
    let melhorTexto = null, melhorData = null;
    clientes.forEach((c) => {
        const d = parseDisplayDate(c.dataBusca);
        if (d && (!melhorData || d > melhorData)) { melhorData = d; melhorTexto = c.dataBusca; }
    });
    return melhorTexto;
}

// Reserva de 6 meses (ver handleUpdateRadarClienteStatus no backend): quem
// agendou prospecção primeiro trava a empresa pros outros vendedores. Fato
// puro (não depende de quem está olhando) — usado pra MOSTRAR quem está
// com a empresa reservada, inclusive pro admin (que ignora a trava, mas
// ainda quer saber quem está trabalhando o quê).
function reservaAtiva(cliente) {
    if (!cliente.reservadoPorEmail) return false;
    const ate = parseDisplayDate(cliente.reservadoAte);
    if (!ate) return false;
    return ate >= new Date(new Date().setHours(0, 0, 0, 0));
}

// Deve bloquear os botões de ação PRA ESSE usuário — reserva ativa E de
// outra pessoa (admin ignora a trava, mesmo padrão do backend).
function reservaAtivaDeOutro(cliente) {
    if (!reservaAtiva(cliente)) return false;
    const isAdmin = String(state.currentUser?.profile || '').trim().toLowerCase() === 'admin';
    return !isAdmin && cliente.reservadoPorEmail !== state.currentUser?.email;
}

export async function renderRadarPage(options) {
    const _navOk = navegacaoAtiva();
    ensureStyles('radar');
    const mainContent = document.getElementById('main-content');
    // Permite abrir direto numa aba específica (ex.: KPI "Meus clientes" na
    // Home leva direto pra cá, em vez de sempre cair em Buscar).
    if (options && options.tab) activeRadarTab = options.tab;

    // O item de nav aparece pra qualquer um com o toggle do admin ligado —
    // a exigência de visita recente (ensureCanAccessRadar, backend) só é
    // checada de fato aqui, na hora de abrir a tela. Sem isso, o vendedor
    // via "Radar" sumir do menu sem nenhuma explicação; agora ele entra e
    // a própria tela informa o motivo (ex.: falta registrar visita).
    const acessoCheck = await callAPI('getRadarCidadesDisponiveis', { user: state.currentUser });
    if (acessoCheck.status === 'success') {
        // Fire-and-forget — não atrasa a tela, e uma falha aqui (rede, etc.)
        // não deveria impedir o vendedor de usar o Radar.
        callAPI('registrarAcessoRadar', { user: state.currentUser });
    }
    if (!_navOk()) return;
    if (acessoCheck.status !== 'success') {
        mainContent.innerHTML = `
            <div class="page-header">
                <div><h2>Radar de Clientes</h2><p class="page-subtitle">Encontre empresas por cidade pra prospectar</p></div>
            </div>
            <div class="empty-state">
                <span class="empty-state-icon">🔒</span>
                <p>${escapeHtml(acessoCheck.message || 'Você não tem acesso ao Radar de Clientes no momento.')}</p>
            </div>
        `;
        return;
    }
    cidadesDisponiveis = acessoCheck.cidades || [];

    // Dispara em segundo plano — NÃO espera aqui. A tela (cabeçalho, abas,
    // seletor de cidade) já aparece com o que já temos (cidades, rápido);
    // só quem realmente precisa da lista de empresas (selectCidade,
    // Histórico, Meus Clientes) espera essa promise, cada um na hora que
    // precisar dela, não a tela inteira de saída.
    carregarTodasEmpresas();

    const isAdmin = String(state.currentUser?.profile || '').trim().toLowerCase() === 'admin';
    mainContent.innerHTML = `
        <div class="page-header">
            <div><h2>Radar de Clientes</h2><p class="page-subtitle">Encontre empresas por cidade pra prospectar</p></div>
            <button type="button" class="text-link" id="radar-download-pdf">📄 Baixar PDF</button>
        </div>
        <div class="radar-tabs-row">
            <div class="radar-tabs-bar">
                <button type="button" class="radar-tab${activeRadarTab === 'buscar' ? ' active' : ''}" data-tab="buscar">🔎 Buscar</button>
                <button type="button" class="radar-tab${activeRadarTab === 'historico' ? ' active' : ''}" data-tab="historico">🕘 Histórico</button>
                <button type="button" class="radar-tab${activeRadarTab === 'meus-clientes' ? ' active' : ''}" data-tab="meus-clientes">🤝 Meus Clientes</button>
                <button type="button" class="radar-tab${activeRadarTab === 'acessos' ? ' active' : ''}" data-tab="acessos">📊 Acessos</button>
                <button type="button" class="radar-tab${activeRadarTab === 'panorama' ? ' active' : ''}" data-tab="panorama">📈 Panorama</button>
            </div>
            ${isAdmin ? (() => {
                const adminTabs = ['importar', 'cidades', 'config'];
                const adminAtivo = adminTabs.includes(activeRadarTab);
                return `
                <div class="radar-tab-admin-wrap">
                    <button type="button" class="radar-tab-admin${adminAtivo ? ' active' : ''}" id="radar-tab-admin-btn" aria-haspopup="true" aria-expanded="false">⚙️ Admin ▾</button>
                    <div class="radar-tab-admin-menu" id="radar-tab-admin-menu">
                        <button type="button" class="radar-tab radar-tab-admin-item${activeRadarTab === 'importar' ? ' active' : ''}" data-tab="importar">Importar CSV</button>
                        <button type="button" class="radar-tab radar-tab-admin-item${activeRadarTab === 'cidades' ? ' active' : ''}" data-tab="cidades">Cidades</button>
                        <button type="button" class="radar-tab radar-tab-admin-item${activeRadarTab === 'config' ? ' active' : ''}" data-tab="config">Configurações</button>
                    </div>
                </div>`;
            })() : ''}
        </div>
        <div class="radar-tab-panel${activeRadarTab === 'buscar' ? ' active' : ''}" id="radar-tab-buscar">
            <div id="radar-reservas-expirando-wrap"></div>
            ${RADAR_MAP_ENABLED ? '<div id="radar-map-wrap"></div>' : ''}
            <div class="card radar-search-card">
                <div class="radar-search-card-header">
                    <button type="button" class="radar-search-toggle" id="radar-search-toggle" aria-expanded="true" aria-controls="radar-search-body">
                        <span class="dash-cp-chevron" aria-hidden="true">▾</span>
                        <span class="radar-search-toggle-label">Ocultar filtros</span>
                    </button>
                    <button type="button" class="text-link" id="radar-limpar-filtros" style="display:none">Limpar filtros</button>
                </div>
                <div class="radar-search-card-body" id="radar-search-body">
                    <div class="form-group">
                        <label for="radar-cidade">Cidade</label>
                        <div class="searchable-select">
                            <input type="text" id="radar-cidade" placeholder="Escolha uma cidade liberada" autocomplete="off">
                            <div class="searchable-select-menu" id="radar-cidade-menu"></div>
                        </div>
                        <p class="field-helper-text" id="radar-dados-info" style="display:none"></p>
                    </div>
                    <div class="form-group" id="radar-status-filtro-group" style="display:none">
                        <div class="radar-status-chips-row">
                            <div class="radar-status-chips" id="radar-status-chips" role="group" aria-label="Filtrar por status"></div>
                            <button type="button" class="text-link radar-score-info-btn" id="radar-score-info-btn">ℹ️ Como funciona a pontuação</button>
                        </div>
                    </div>
                    <button type="button" class="radar-more-filters-toggle" id="radar-more-filters-toggle" style="display:none">
                        <span class="dash-cp-chevron" aria-hidden="true">▾</span> Mais filtros
                    </button>
                    <div class="radar-more-filters-body" id="radar-more-filters-body" style="display:none">
                        <div class="form-group" id="radar-busca-nome-group" style="display:none">
                            <label for="radar-busca-nome">Buscar por nome ou CNPJ</label>
                            <input type="text" id="radar-busca-nome" placeholder="Digite pra filtrar a lista..." autocomplete="off">
                        </div>
                        <div class="form-group" id="radar-segmento-group" style="display:none">
                            <label for="radar-segmento">Segmento</label>
                            <select id="radar-segmento">
                                <option value="">Todos os segmentos</option>
                            </select>
                        </div>
                        <div class="form-group" id="radar-prioridade-group" style="display:none">
                            <label for="radar-prioridade">Prioridade</label>
                            <select id="radar-prioridade"><option value="">Todas as prioridades</option><option value="Alta">Alta (70–100)</option><option value="Media">Media (40–69)</option><option value="Baixa">Baixa (0–39)</option></select>
                        </div>
                    </div>
                </div>
            </div>
            ${RADAR_EMPRESA_MAP_ENABLED ? '<div id="radar-empresa-map-wrap"></div>' : ''}
            <div id="radar-results"></div>
        </div>
        <div class="radar-tab-panel${activeRadarTab === 'historico' ? ' active' : ''}" id="radar-tab-historico">
            <div class="card radar-search-card">
                <div class="radar-search-card-header">
                    <button type="button" class="radar-search-toggle" id="radar-historico-search-toggle" aria-expanded="true" aria-controls="radar-historico-search-body">
                        <span class="dash-cp-chevron" aria-hidden="true">▾</span>
                        <span class="radar-search-toggle-label">Ocultar filtros</span>
                    </button>
                    <button type="button" class="text-link" id="radar-historico-limpar-filtros">Limpar filtros</button>
                </div>
                <div class="radar-search-card-body" id="radar-historico-search-body">
                    <div class="form-group">
                        <label for="radar-historico-busca-nome">Buscar por nome ou CNPJ</label>
                        <input type="text" id="radar-historico-busca-nome" placeholder="Digite pra filtrar a lista..." autocomplete="off">
                    </div>
                    <div class="form-group">
                        <label for="radar-historico-status">Status</label>
                        <select id="radar-historico-status">
                            <option value="todos">Todos</option>
                            <option value="buscado">Nunca contatado</option>
                            <option value="ja_atendido">Já é cliente</option>
                            <option value="recusado">Recusou</option>
                            <option value="prospeccao_agendada">Prospecção agendada</option>
                        </select>
                    </div>
                    <p class="field-helper-text" id="radar-historico-scope-label"></p>
                    <button type="button" class="text-link" id="radar-historico-scope-btn" style="display:none">Ver todas as cidades</button>
                </div>
            </div>
            <div id="radar-historico-results"></div>
        </div>
        <div class="radar-tab-panel${activeRadarTab === 'meus-clientes' ? ' active' : ''}" id="radar-tab-meus-clientes">
            <div id="radar-meus-clientes-results">${inlineLoading()}</div>
        </div>
        <div class="radar-tab-panel${activeRadarTab === 'acessos' ? ' active' : ''}" id="radar-tab-acessos">
            <div id="radar-acessos-results">${inlineLoading()}</div>
        </div>
        <div class="radar-tab-panel${activeRadarTab === 'panorama' ? ' active' : ''}" id="radar-tab-panorama">
            <div id="radar-panorama-results">${inlineLoading()}</div>
        </div>
        ${isAdmin ? `
            <div class="radar-tab-panel${activeRadarTab === 'importar' ? ' active' : ''}" id="radar-tab-importar">
                <div class="card">
                    <h3 style="margin-top:0">Importar base do Radar (CSV)</h3>
                    <p class="helper-text" style="text-align:left">
                        Sobe o CSV exportado do programa de consulta de CNPJ. Empresa nova entra
                        como "nunca contatada"; empresa já cadastrada (mesmo CNPJ) só atualiza os
                        dados informativos — o status dado pelo vendedor nunca é sobrescrito.
                        Cidade nova é liberada automaticamente pra todo mundo.
                    </p>
                    <div class="form-group full-width">
                        <label for="radar-import-file">Arquivo CSV</label>
                        <input type="file" id="radar-import-file" accept=".csv,text/csv">
                    </div>
                    <div class="form-actions">
                        <button type="button" class="primary-button" id="radar-import-btn" disabled>Importar</button>
                    </div>
                    <div id="radar-import-summary" style="margin-top:1rem"></div>
                </div>
                <div class="card">
                    <h3 style="margin-top:0">Cruzar com Base de Clientes</h3>
                    <p class="helper-text" style="text-align:left">
                        Compara o CNPJ de cada empresa do Radar com o CNPJ da Base de Clientes
                        (Admin → Importação → Clientes). Empresa que já é cliente vira "já
                        atendido" automaticamente. Só marca — nunca desfaz um status já dado
                        manualmente.
                    </p>
                    <div class="form-actions">
                        <button type="button" class="primary-button" id="radar-cruzar-btn">Cruzar agora</button>
                    </div>
                    <div id="radar-cruzar-summary" style="margin-top:1rem"></div>
                </div>
            </div>
        ` : ''}
        ${isAdmin ? `
            <div class="radar-tab-panel${activeRadarTab === 'cidades' ? ' active' : ''}" id="radar-tab-cidades">
                <div class="card">
                    <h3 style="margin-top:0">Gerenciar acesso por cidade</h3>
                    <p class="helper-text" style="text-align:left">
                        Por padrão, cidade liberada fica visível pra todo mundo com acesso ao Radar.
                        Pra restringir uma cidade a uma equipe ou a um vendedor específico, escolha
                        abaixo — a mudança já vale pra próxima vez que alguém abrir o Radar.
                    </p>
                    <div class="form-group full-width">
                        <label for="radar-cidades-filtro">Buscar cidade</label>
                        <input type="text" id="radar-cidades-filtro" placeholder="Filtrar por nome...">
                    </div>
                </div>
                <div id="radar-cidades-admin-results">${inlineLoading()}</div>
            </div>
        ` : ''}
        ${isAdmin ? `
            <div class="radar-tab-panel${activeRadarTab === 'config' ? ' active' : ''}" id="radar-tab-config">
                <div class="card">
                    <h3 style="margin-top:0">Regras do Radar</h3>
                    <div class="form-group full-width">
                        <label for="radar-cfg-reserva-meses">Duração da reserva (meses)</label>
                        <input type="number" id="radar-cfg-reserva-meses" min="1" max="24">
                        <p class="field-helper-text">
                            Quando um vendedor clica em "Agendar prospecção", a empresa fica reservada
                            só pra ele por esse tempo — nenhum outro vendedor consegue agir nela até a
                            reserva expirar ou ele concluir (marcar "já é atendido" ou "recusou").
                        </p>
                    </div>
                    <div class="form-group full-width">
                        <label for="radar-cfg-visita-dias">Dias sem visita registrada pra perder acesso</label>
                        <input type="number" id="radar-cfg-visita-dias" min="1" max="90">
                        <p class="field-helper-text">
                            Vendedor e gerente só acessam o Radar se tiverem registrado pelo menos 1
                            visita (cliente ativo ou prospecção, qualquer tipo) dentro desse prazo. Sem
                            isso, o Radar não deveria virar substituto do trabalho de campo já registrado
                            no resto do app. Admin sempre acessa, sem essa exigência.
                        </p>
                    </div>
                    <div class="form-group full-width">
                        <label for="radar-cfg-geo-limite">Limite mensal de geocodificação (créditos)</label>
                        <input type="number" id="radar-cfg-geo-limite" min="1" max="100000">
                        <p class="field-helper-text">
                            Quem geocodifica é o script à parte (fora do app, direto na planilha) — esse
                            número é só o limite que ele respeita sozinho antes de parar por esse mês.
                        </p>
                    </div>
                    <div class="form-group full-width">
                        <label for="radar-cfg-score-segmentos">Segmentos prioritarios</label>
                        <textarea id="radar-cfg-score-segmentos" rows="3" placeholder="Ex.: hospitais, industrias, supermercados"></textarea>
                        <p class="field-helper-text">Separe por virgula ou uma linha por segmento. Cada correspondencia soma 20 pontos.</p>
                    </div>
                    <div class="form-group full-width">
                        <label for="radar-cfg-score-cidades">Cidades prioritarias</label>
                        <textarea id="radar-cfg-score-cidades" rows="3" placeholder="Ex.: Bauru|SP, Marilia|SP"></textarea>
                        <p class="field-helper-text">Use Cidade ou Cidade|UF, separadas por virgula ou linha. Cada correspondencia soma 15 pontos.</p>
                    </div>
                    <div class="form-actions">
                        <button type="button" class="primary-button" id="radar-cfg-salvar">Salvar</button>
                    </div>
                </div>
                <div class="card" id="radar-cfg-geo-status">
                    <h3 style="margin-top:0">Geocodificação por empresa</h3>
                    <div class="page-subtitle" id="radar-cfg-geo-resumo">${inlineLoading()}</div>
                </div>
            </div>
        ` : ''}
    `;

    document.getElementById('radar-download-pdf').addEventListener('click', () => window.print());

    document.querySelectorAll('.radar-tab').forEach((tab) => {
        tab.addEventListener('click', () => {
            activeRadarTab = tab.dataset.tab;
            document.querySelectorAll('.radar-tab').forEach((t) => t.classList.remove('active'));
            document.querySelectorAll('.radar-tab-panel').forEach((p) => p.classList.remove('active'));
            tab.classList.add('active');
            document.getElementById(`radar-tab-${tab.dataset.tab}`)?.classList.add('active');
            if (tab.dataset.tab === 'historico' && !historicoLoaded) {
                historicoLoaded = true;
                loadHistorico();
            }
            // Meus Clientes é só um filtro em memória (todasEmpresas já
            // carregado) — recalcula toda vez que a aba é aberta, sem custo
            // de rede, pra sempre refletir a ação mais recente do usuário.
            if (tab.dataset.tab === 'meus-clientes') {
                loadMeusClientes();
            }
            if (tab.dataset.tab === 'acessos' && !acessosLoaded) {
                acessosLoaded = true;
                loadAcessos();
            }
            if (tab.dataset.tab === 'panorama' && !panoramaLoaded) {
                panoramaLoaded = true;
                loadPanorama();
            }
            if (tab.dataset.tab === 'cidades' && !cidadesAdminLoaded) {
                cidadesAdminLoaded = true;
                loadCidadesAdmin();
            }
            // Aba admin (Importar CSV/Cidades/Configurações) mora dentro do
            // menu "⚙️ Admin" — o botão que abre o menu precisa continuar
            // destacado quando uma delas está ativa, e o menu fecha depois
            // de escolher uma.
            const adminBtnEl = document.getElementById('radar-tab-admin-btn');
            if (adminBtnEl) adminBtnEl.classList.toggle('active', ['importar', 'cidades', 'config'].includes(activeRadarTab));
            document.getElementById('radar-tab-admin-menu')?.classList.remove('open');
            if (_radarAdminMenuOutsideClick) { document.removeEventListener('click', _radarAdminMenuOutsideClick); _radarAdminMenuOutsideClick = null; }
        });
    });

    // Menu "⚙️ Admin" — mesmo padrão de fechar-ao-clicar-fora do menu "⋮"
    // do Funil/Propostas (ver _qeMenuOutsideClick nesses arquivos): listener
    // em document removido e reatribuído a cada abertura, pra não vazar
    // entre trocas de aba/reaberturas da tela do Radar.
    const adminMenuBtn = document.getElementById('radar-tab-admin-btn');
    const adminMenuEl = document.getElementById('radar-tab-admin-menu');
    if (adminMenuBtn && adminMenuEl) {
        adminMenuBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const abrir = !adminMenuEl.classList.contains('open');
            if (_radarAdminMenuOutsideClick) { document.removeEventListener('click', _radarAdminMenuOutsideClick); _radarAdminMenuOutsideClick = null; }
            adminMenuEl.classList.toggle('open', abrir);
            adminMenuBtn.setAttribute('aria-expanded', String(abrir));
            if (abrir) {
                _radarAdminMenuOutsideClick = () => {
                    adminMenuEl.classList.remove('open');
                    adminMenuBtn.setAttribute('aria-expanded', 'false');
                    document.removeEventListener('click', _radarAdminMenuOutsideClick);
                    _radarAdminMenuOutsideClick = null;
                };
                document.addEventListener('click', _radarAdminMenuOutsideClick);
            }
        });
    }

    if (isAdmin) { bindImportTab(); bindConfigTab(); }

    await renderBuscarTab();
    if (!_navOk()) return;

    if (activeRadarTab === 'historico') {
        historicoLoaded = true;
        loadHistorico();
    } else if (activeRadarTab === 'meus-clientes') {
        loadMeusClientes();
    } else if (activeRadarTab === 'acessos') {
        acessosLoaded = true;
        await loadAcessos();
        if (!_navOk()) return;
    } else if (activeRadarTab === 'panorama') {
        panoramaLoaded = true;
        await loadPanorama();
        if (!_navOk()) return;
    } else if (activeRadarTab === 'cidades' && isAdmin) {
        cidadesAdminLoaded = true;
        await loadCidadesAdmin();
        if (!_navOk()) return;
    }
}

function bindImportTab() {
    const fileInput = document.getElementById('radar-import-file');
    const importBtn = document.getElementById('radar-import-btn');
    const summaryEl = document.getElementById('radar-import-summary');
    let selectedFile = null;

    fileInput.addEventListener('change', () => {
        selectedFile = fileInput.files && fileInput.files[0] ? fileInput.files[0] : null;
        importBtn.disabled = !selectedFile;
        summaryEl.innerHTML = '';
    });

    importBtn.addEventListener('click', () => {
        if (!selectedFile) return;
        setSaving(true, importBtn, 'Importando...');
        summaryEl.innerHTML = '';
        const reader = new FileReader();
        reader.onload = async () => {
            const csvText = String(reader.result || '');
            const result = await callAPI('importRadarClientesCsv', { user: state.currentUser, csvText });
            setSaving(false, importBtn);
            if (result.status !== 'success') {
                summaryEl.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Erro ao importar o CSV.')}</p>`;
                return;
            }
            summaryEl.innerHTML = `
                <div class="card" style="background:var(--bg-alt, #f8fafc)">
                    <p style="margin:0 0 0.4rem"><strong>${result.novas}</strong> empresa(s) nova(s)</p>
                    <p style="margin:0 0 0.4rem"><strong>${result.atualizadas}</strong> empresa(s) atualizada(s)</p>
                    ${result.cidadesAdicionadas ? `<p style="margin:0 0 0.4rem"><strong>${result.cidadesAdicionadas}</strong> cidade(s) nova(s) liberada(s)</p>` : ''}
                    ${result.ignoradas ? `<p style="margin:0 0 0.4rem">${result.ignoradas} linha(s) ignorada(s) (sem CNPJ, Cliente ou Cidade)</p>` : ''}
                    ${result.duplicadasNoArquivo ? `<p style="margin:0">${result.duplicadasNoArquivo} linha(s) duplicada(s) dentro do próprio arquivo</p>` : ''}
                </div>
            `;
            showToast('Importação concluída.');
            fileInput.value = '';
            selectedFile = null;
            importBtn.disabled = true;
            // A importação pode ter trazido empresas/cidades novas —
            // recarrega a cópia local pra Buscar/Histórico/Meus Clientes já
            // refletirem sem precisar sair e voltar pro Radar.
            const [novasCidadesResult, novosClientesResult] = await Promise.all([
                callAPI('getRadarCidadesDisponiveis', { user: state.currentUser }),
                callAPI('getRadarClientes', { user: state.currentUser, scope: 'all' })
            ]);
            if (novasCidadesResult.status === 'success') cidadesDisponiveis = novasCidadesResult.cidades || [];
            if (novosClientesResult.status === 'success') todasEmpresas = novosClientesResult.clientes || [];
        };
        reader.onerror = () => {
            setSaving(false, importBtn);
            summaryEl.innerHTML = `<p class="error-message">Não foi possível ler o arquivo.</p>`;
        };
        reader.readAsText(selectedFile, 'UTF-8');
    });

    const cruzarBtn = document.getElementById('radar-cruzar-btn');
    const cruzarSummaryEl = document.getElementById('radar-cruzar-summary');
    cruzarBtn.addEventListener('click', async () => {
        setSaving(true, cruzarBtn, 'Cruzando...');
        cruzarSummaryEl.innerHTML = '';
        const result = await callAPI('cruzarClientesComRadar', { user: state.currentUser });
        setSaving(false, cruzarBtn);
        if (result.status !== 'success') {
            cruzarSummaryEl.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Erro ao cruzar com a Base de Clientes.')}</p>`;
            return;
        }
        cruzarSummaryEl.innerHTML = `
            <div class="card" style="background:var(--bg-alt, #f8fafc)">
                <p style="margin:0 0 0.4rem"><strong>${result.clientesComCnpj}</strong> CNPJ(s) na Base de Clientes</p>
                <p style="margin:0"><strong>${result.atualizados}</strong> empresa(s) do Radar marcada(s) como já cliente</p>
            </div>
        `;
        showToast(`${result.atualizados} empresa(s) marcada(s) como já cliente.`);
        if (result.atualizados > 0) {
            const novosClientesResult = await callAPI('getRadarClientes', { user: state.currentUser, scope: 'all' });
            if (novosClientesResult.status === 'success') todasEmpresas = novosClientesResult.clientes || [];
        }
    });
}

function bindConfigTab() {
    const reservaInput = document.getElementById('radar-cfg-reserva-meses');
    const visitaInput = document.getElementById('radar-cfg-visita-dias');
    const limiteInput = document.getElementById('radar-cfg-geo-limite');
    const segmentosInput = document.getElementById('radar-cfg-score-segmentos');
    const cidadesInput = document.getElementById('radar-cfg-score-cidades');
    const geoResumoEl = document.getElementById('radar-cfg-geo-resumo');
    const saveBtn = document.getElementById('radar-cfg-salvar');

    callAPI('getEmailConfig', { user: state.currentUser }).then((result) => {
        if (result.status !== 'success') return;
        reservaInput.value = result.data.radar_reserva_meses || '6';
        visitaInput.value = result.data.radar_visita_dias || '7';
        limiteInput.value = result.data.radar_geocoding_limite_mensal || '50';
        segmentosInput.value = result.data.radar_score_segmentos_prioritarios || '';
        cidadesInput.value = result.data.radar_score_cidades_prioritarias || '';
        renderGeoResumo(result.data, geoResumoEl);
    });

    saveBtn.addEventListener('click', async () => {
        const reservaMeses = Number(reservaInput.value);
        const visitaDias = Number(visitaInput.value);
        const limiteMensal = Number(limiteInput.value);
        if (!reservaMeses || reservaMeses < 1) { showToast('Informe uma duração de reserva válida.', true); return; }
        if (!visitaDias || visitaDias < 1) { showToast('Informe um número de dias válido.', true); return; }
        if (!limiteMensal || limiteMensal < 1) { showToast('Informe um limite de geocodificação válido.', true); return; }
        setSaving(true, saveBtn, 'Salvando...');
        const result = await callAPI('saveEmailConfig', {
            user: state.currentUser,
            config: {
                radar_reserva_meses: String(reservaMeses),
                radar_visita_dias: String(visitaDias),
                radar_geocoding_limite_mensal: String(limiteMensal),
                radar_score_segmentos_prioritarios: segmentosInput.value.trim(),
                radar_score_cidades_prioritarias: cidadesInput.value.trim()
            }
        });
        setSaving(false, saveBtn);
        if (result.status === 'success') {
            showToast('Configurações do Radar salvas.');
        } else {
            showToast(result.message || 'Não foi possível salvar.', true);
        }
    });
}

// Só leitura — quem escreve radar_geocoding_usado_mes/mes_referencia é o
// script à parte (scripts/radar-geocoding-backfill.gs), nunca o app. Se a
// referência de mês salva não bate com o mês atual, o script ainda não
// rodou desse mês — mostra 0 em vez do número (já zerado) do mês passado.
async function renderGeoResumo(configData, el) {
    const _navOk = navegacaoAtiva();
    const mesAtual = new Date().toISOString().slice(0, 7);
    const usado = configData.radar_geocoding_mes_referencia === mesAtual
        ? (configData.radar_geocoding_usado_mes || '0') : '0';
    const limite = configData.radar_geocoding_limite_mensal || '50';

    if (!todasEmpresas) await carregarTodasEmpresas();
    if (!_navOk()) return;
    if (!document.body.contains(el)) return;
    const clientes = todasEmpresas;
    let comCoordenada = 0, semCoordenada = 0, pendente = 0;
    clientes.forEach((c) => {
        if (c.latitude === 'sem_coordenada') semCoordenada++;
        else if (c.latitude) comCoordenada++;
        else pendente++;
    });
    el.innerHTML = `Créditos usados este mês: <strong>${escapeHtml(usado)} de ${escapeHtml(limite)}</strong>.<br>` +
        `${clientes.length} empresa(s) no total — ${comCoordenada} geocodificada(s), ` +
        `${semCoordenada} sem coordenada disponível, ${pendente} ainda pendente(s).`;
}

// Aviso de renovação — reservas do PRÓPRIO usuário vencendo em até 7 dias.
// Calculado em cima de todasEmpresas (já carregado), sem chamada ao
// servidor — antes era 1 chamada dedicada (getRadarReservasExpirando) toda
// vez que a aba Buscar abria.
const DIAS_AVISO_RENOVACAO_RESERVA = 7;

async function renderReservasExpirando() {
    const _navOk = navegacaoAtiva();
    const wrap = document.getElementById('radar-reservas-expirando-wrap');
    if (!wrap) return;
    if (!todasEmpresas) await carregarTodasEmpresas();
    if (!_navOk()) return;
    // A tela pode ter mudado de aba enquanto essa promise resolvia.
    if (!document.getElementById('radar-reservas-expirando-wrap')) return;
    const email = String(state.currentUser?.email || '').trim().toLowerCase();
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    const limite = new Date(hoje);
    limite.setDate(limite.getDate() + DIAS_AVISO_RENOVACAO_RESERVA);
    const clientes = todasEmpresas.filter((c) => {
        if (String(c.reservadoPorEmail || '').trim().toLowerCase() !== email) return false;
        const ate = parseDisplayDate(c.reservadoAte);
        return !!ate && ate >= hoje && ate <= limite;
    });
    if (!clientes.length) {
        wrap.innerHTML = '';
        return;
    }
    wrap.innerHTML = `
        <div class="radar-reserva-aviso">
            <strong>${clientes.length === 1 ? 'Uma reserva sua vence' : `${clientes.length} reservas suas vencem`} em até 7 dias:</strong>
            <div class="radar-reservas-expirando-list">
                ${clientes.map((c) => `
                    <div class="radar-reserva-expirando-item">
                        <span>${escapeHtml(c.nomeFantasia || c.nome || 'Empresa')} — vence em ${escapeHtml(c.reservadoAte)}</span>
                        <button type="button" class="mini-button" data-renovar-id="${escapeHtml(c.id)}">Renovar</button>
                    </div>
                `).join('')}
            </div>
        </div>
    `;
    wrap.querySelectorAll('[data-renovar-id]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            setSaving(true, btn, 'Renovando...');
            const renovarResult = await callAPI('renovarReservaRadarCliente', { user: state.currentUser, id: btn.dataset.renovarId });
            if (renovarResult.status === 'success') {
                const c = todasEmpresas.find((x) => String(x.id) === String(btn.dataset.renovarId));
                if (c) c.reservadoAte = renovarResult.reservadoAte;
                showToast('Reserva renovada.');
                renderReservasExpirando();
                rerenderRadarList();
            } else {
                showToast(renovarResult.message || 'Não foi possível renovar.', true);
                setSaving(false, btn);
            }
        });
    });
}

// Botão "Ocultar/Mostrar filtros" — some com o corpo do card (todos os
// campos), deixando só o cabeçalho, pra sobrar tela pra lista de
// resultados depois que os filtros já foram ajustados. Usado nas abas
// Buscar e Histórico (cada uma com seu próprio par toggle/body).
function wireSearchCardToggle(toggleId, bodyId) {
    const toggleBtn = document.getElementById(toggleId);
    const body = document.getElementById(bodyId);
    if (!toggleBtn || !body) return;
    toggleBtn.addEventListener('click', () => {
        const collapsing = body.style.display !== 'none';
        body.style.display = collapsing ? 'none' : '';
        toggleBtn.setAttribute('aria-expanded', String(!collapsing));
        toggleBtn.classList.toggle('is-collapsed', collapsing);
        toggleBtn.querySelector('.radar-search-toggle-label').textContent = collapsing ? 'Mostrar filtros' : 'Ocultar filtros';
    });
}

async function renderBuscarTab() {
    renderReservasExpirando();
    const resultsEl = document.getElementById('radar-results');
    const cidades = cidadesDisponiveis;

    if (cidades.length === 0) {
        resultsEl.innerHTML = `
            <div class="empty-state">
                <span class="empty-state-icon">📍</span>
                <p>Nenhuma cidade liberada ainda.</p>
            </div>
        `;
        return;
    }

    resultsEl.innerHTML = `<div class="empty-state"><span class="empty-state-icon">🔍</span><p>Escolha uma cidade acima pra ver as empresas.</p></div>`;

    const cidadeInput = document.getElementById('radar-cidade');
    const cidadeMenu = document.getElementById('radar-cidade-menu');
    const dadosInfoEl = document.getElementById('radar-dados-info');
    const buscaNomeGroup = document.getElementById('radar-busca-nome-group');
    const buscaNomeInput = document.getElementById('radar-busca-nome');
    const segmentoGroup = document.getElementById('radar-segmento-group');
    const segmentoInput = document.getElementById('radar-segmento');
    const statusFiltroGroup = document.getElementById('radar-status-filtro-group');
    const prioridadeGroup = document.getElementById('radar-prioridade-group');
    const prioridadeInput = document.getElementById('radar-prioridade');
    const limparBtn = document.getElementById('radar-limpar-filtros');
    const maisFiltrosToggle = document.getElementById('radar-more-filters-toggle');
    const maisFiltrosBody = document.getElementById('radar-more-filters-body');
    wireSearchCardToggle('radar-search-toggle', 'radar-search-body');

    maisFiltrosToggle.addEventListener('click', () => {
        const abrindo = maisFiltrosBody.style.display === 'none';
        maisFiltrosBody.style.display = abrindo ? '' : 'none';
        maisFiltrosToggle.classList.toggle('is-open', abrindo);
    });
    document.getElementById('radar-score-info-btn').addEventListener('click', showScoreLegendModal);

    const selectCidade = async (match) => {
        cidadeInput.value = cidadeLabel(match);
        if (!todasEmpresas) {
            resultsEl.innerHTML = loadingState('📡', 'Carregando empresas...');
            await carregarTodasEmpresas();
        }
        const cidadeLower = match.cidade.trim().toLowerCase();
        const ufLower = String(match.uf || '').trim().toLowerCase();
        currentClientes = todasEmpresas.filter((c) =>
            c.cidade.trim().toLowerCase() === cidadeLower && (!ufLower || c.uf.trim().toLowerCase() === ufLower));
        currentCidade = { cidade: match.cidade, uf: match.uf, lat: match.lat, lng: match.lng };
        buscaNomeGroup.style.display = '';
        segmentoGroup.style.display = '';
        statusFiltroGroup.style.display = '';
        prioridadeGroup.style.display = '';
        limparBtn.style.display = '';
        maisFiltrosToggle.style.display = '';
        // Data mais recente entre as empresas da cidade — dá pra ter noção
        // de quão desatualizada a base pode estar (importação é periódica,
        // não em tempo real).
        const maisRecente = maisRecenteDataBusca(currentClientes);
        if (maisRecente) {
            dadosInfoEl.textContent = `Dados consultados em ${maisRecente}`;
            dadosInfoEl.style.display = '';
        } else {
            dadosInfoEl.style.display = 'none';
        }
        populateSegmentoOptions(segmentoInput);
        renderRadarResults(resultsEl);
        updateHistoricoScopeLabel();
        mapApi?.selectCityOnMap(match);
    };

    initializeSearchableInput({
        input: cidadeInput,
        menu: cidadeMenu,
        items: cidades.map(cidadeLabel),
        onSelect: (value) => {
            const match = cidades.find((c) => cidadeLabel(c) === value);
            if (match) selectCidade(match);
        }
    });

    buscaNomeInput.addEventListener('input', () => renderRadarResults(resultsEl));

    segmentoInput.addEventListener('change', () => renderRadarResults(resultsEl));
    prioridadeInput.addEventListener('change', () => renderRadarResults(resultsEl));

    // Depois de escolher uma cidade não tinha como voltar a ver todas as
    // cidades liberadas no mapa sem recarregar a aba — "Limpar filtros"
    // desfaz a seleção de cidade (e os filtros de segmento/status junto).
    limparBtn.addEventListener('click', () => {
        currentCidade = null;
        currentClientes = [];
        cidadeInput.value = '';
        buscaNomeInput.value = '';
        segmentoInput.value = '';
        prioridadeInput.value = '';
        buscaNomeGroup.style.display = 'none';
        segmentoGroup.style.display = 'none';
        statusFiltroGroup.style.display = 'none';
        prioridadeGroup.style.display = 'none';
        limparBtn.style.display = 'none';
        maisFiltrosToggle.style.display = 'none';
        maisFiltrosBody.style.display = 'none';
        maisFiltrosToggle.classList.remove('is-open');
        dadosInfoEl.style.display = 'none';
        resultsEl.innerHTML = `<div class="empty-state"><span class="empty-state-icon">🔍</span><p>Escolha uma cidade acima pra ver as empresas.</p></div>`;
        if (empresaMapInstance) { empresaMapInstance.remove(); empresaMapInstance = null; }
        // Elemento só existe com RADAR_EMPRESA_MAP_ENABLED=true (mapa por
        // empresa está desligado no momento) — sem essa checagem, "Limpar
        // filtros" quebrava com "Cannot set properties of null" toda vez.
        const empresaMapWrapEl = document.getElementById('radar-empresa-map-wrap');
        if (empresaMapWrapEl) empresaMapWrapEl.innerHTML = '';
        mapApi?.clearFiltro();
    });

    mapApi = RADAR_MAP_ENABLED ? renderCidadeMapa(cidades, selectCidade) : null;
}

// Dropdown com um resumo de verdade (valores que realmente existem nessa
// cidade) em vez de campo livre — o vendedor via a lista em vez de ter que
// adivinhar o que digitar. Cai pro CNAE quando Segmento vier vazio (dado
// importado antes dessa coluna existir no CSV).
function populateSegmentoOptions(segmentoSelect) {
    const valores = new Set();
    currentClientes.forEach((c) => {
        const v = String(c.segmento || c.cnaeDescricao || '').trim();
        if (v) valores.add(v);
    });
    const ordenados = Array.from(valores).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    segmentoSelect.innerHTML = '<option value="">Todos os segmentos</option>' +
        ordenados.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');
}

const MAP_ZOOM_MIN = 1;
const MAP_ZOOM_MAX = 10;

// Mapa esquemático (contorno estático + pins) por cima da lista de
// cidades — só entram cidades com Lat/Lng resolvida (ver seção 6 do
// plano); quem não tem coordenada continua acessível pelo campo de busca
// acima, que não muda nada com ou sem mapa. Arrastar (mouse/touch) e zoom
// (scroll, pinça de 2 dedos, botões +/-) via transform num <g> interno —
// o path/pins em si nunca mudam, só a transformação aplicada por cima.
function renderCidadeMapa(cidades, onSelect) {
    const wrap = document.getElementById('radar-map-wrap');
    if (!wrap) return;
    const comCoordenada = cidades.filter((c) => c.lat !== null && c.lng !== null && !Number.isNaN(c.lat) && !Number.isNaN(c.lng));
    if (comCoordenada.length === 0) { wrap.innerHTML = ''; return; }

    const pins = comCoordenada.map((c) => {
        const { x, y } = projectLatLng(c.lat, c.lng);
        return `<circle class="radar-map-pin" cx="${x}" cy="${y}" r="5" data-cidade="${escapeHtml(c.cidade)}" data-uf="${escapeHtml(c.uf)}"><title>${escapeHtml(cidadeLabel(c))}</title></circle>`;
    }).join('');
    const estados = BRAZIL_STATE_PATHS.map((s) =>
        `<path d="${s.d}" class="radar-map-state${currentCidade && currentCidade.uf === s.sigla ? ' active' : ''}" data-uf="${s.sigla}"><title>${s.sigla}</title></path>`
    ).join('');

    wrap.innerHTML = `
        <div class="card radar-map-card">
            <div class="radar-map-viewport">
                <svg viewBox="0 0 ${BRAZIL_MAP_SIZE} ${BRAZIL_MAP_SIZE}" class="radar-map-svg" id="radar-map-svg" role="img" aria-label="Mapa com as cidades liberadas do Radar — arraste pra mover, use scroll ou pinça pra dar zoom">
                    <g id="radar-map-group">
                        <path d="${BRAZIL_OUTLINE_PATH}" class="radar-map-outline"></path>
                        ${estados}
                        ${pins}
                    </g>
                </svg>
                <div class="radar-map-toolbar">
                    <button type="button" class="radar-map-zoom-btn" id="radar-map-zoom-in" aria-label="Aumentar zoom">+</button>
                    <button type="button" class="radar-map-zoom-btn" id="radar-map-zoom-out" aria-label="Diminuir zoom">−</button>
                    <button type="button" class="radar-map-zoom-btn" id="radar-map-zoom-reset" aria-label="Redefinir zoom">⟲</button>
                </div>
            </div>
        </div>
    `;

    wrap.querySelectorAll('.radar-map-pin').forEach((pin) => {
        pin.addEventListener('click', () => {
            if (mapDragged) return; // arrastar não deve também selecionar a cidade
            const match = comCoordenada.find((c) => c.cidade === pin.dataset.cidade && c.uf === pin.dataset.uf);
            if (match) onSelect(match);
        });
    });

    const svg = document.getElementById('radar-map-svg');
    const group = document.getElementById('radar-map-group');
    let scale = 1, tx = 0, ty = 0;
    let mapDragged = false;

    function applyTransform() {
        group.setAttribute('transform', `translate(${tx},${ty}) scale(${scale})`);
    }
    applyTransform();

    // Raio do pin fica dentro do <g> transformado, então escala junto com o
    // zoom (vector-effect="non-scaling-stroke" só protege o contorno, não o
    // raio) — sem isso, o zoom automático da cidade (7x) deixava o pin 7x
    // maior na tela. Chamado sempre que `scale` muda por interação do
    // usuário, pra manter o pin do mesmo tamanho em qualquer zoom.
    function refreshPinRadii() {
        document.querySelectorAll('.radar-map-pin').forEach((pin) => {
            pin.setAttribute('r', (5 / scale).toFixed(2));
        });
    }

    function clampPan(nextScale, nextTx, nextTy) {
        const slack = BRAZIL_MAP_SIZE * 0.4;
        const min = (1 - nextScale) * BRAZIL_MAP_SIZE - slack;
        const max = slack;
        return { tx: Math.min(max, Math.max(min, nextTx)), ty: Math.min(max, Math.max(min, nextTy)) };
    }

    function toSvgPoint(clientX, clientY) {
        const pt = svg.createSVGPoint();
        pt.x = clientX;
        pt.y = clientY;
        const ctm = svg.getScreenCTM();
        if (!ctm) return { x: 0, y: 0 };
        const p = pt.matrixTransform(ctm.inverse());
        return { x: p.x, y: p.y };
    }

    function zoomAt(svgPoint, nextScaleRaw) {
        const nextScale = Math.min(MAP_ZOOM_MAX, Math.max(MAP_ZOOM_MIN, nextScaleRaw));
        // Ponto do desenho (espaço interno do <g>, antes do transform) que
        // está embaixo do cursor/centro do gesto — precisa continuar embaixo
        // dele depois do zoom, senão o mapa "pula".
        const localX = (svgPoint.x - tx) / scale;
        const localY = (svgPoint.y - ty) / scale;
        const nextTx = svgPoint.x - localX * nextScale;
        const nextTy = svgPoint.y - localY * nextScale;
        scale = nextScale;
        ({ tx, ty } = clampPan(scale, nextTx, nextTy));
        applyTransform();
        refreshPinRadii();
    }

    svg.addEventListener('wheel', (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
        zoomAt(toSvgPoint(e.clientX, e.clientY), scale * factor);
    }, { passive: false });

    document.getElementById('radar-map-zoom-in').addEventListener('click', () => {
        zoomAt(toSvgPoint(...svgCenterClient()), scale * 1.4);
    });
    document.getElementById('radar-map-zoom-out').addEventListener('click', () => {
        zoomAt(toSvgPoint(...svgCenterClient()), scale / 1.4);
    });
    document.getElementById('radar-map-zoom-reset').addEventListener('click', () => {
        scale = 1; tx = 0; ty = 0;
        applyTransform();
        refreshPinRadii();
    });

    function svgCenterClient() {
        const rect = svg.getBoundingClientRect();
        return [rect.left + rect.width / 2, rect.top + rect.height / 2];
    }

    // Arrastar com mouse/caneta/1 dedo; pinça com 2 dedos pra zoom — tudo
    // via Pointer Events (unifica mouse e touch num só conjunto de handlers).
    const activePointers = new Map(); // pointerId -> {x, y} (client)
    let dragStart = null; // { svgX, svgY, tx, ty }
    let pinch = null; // { startDist, startScale, midSvg }

    function pointerDistance() {
        const pts = Array.from(activePointers.values());
        return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }

    svg.addEventListener('pointerdown', (e) => {
        svg.setPointerCapture(e.pointerId);
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        mapDragged = false;
        if (activePointers.size === 2) {
            dragStart = null;
            const pts = Array.from(activePointers.values());
            const midClient = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
            pinch = { startDist: pointerDistance(), startScale: scale, midSvg: toSvgPoint(midClient.x, midClient.y) };
        } else {
            const p = toSvgPoint(e.clientX, e.clientY);
            dragStart = { svgX: p.x, svgY: p.y, tx, ty };
        }
    });

    svg.addEventListener('pointermove', (e) => {
        if (!activePointers.has(e.pointerId)) return;
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

        if (activePointers.size === 2 && pinch) {
            const factor = pointerDistance() / pinch.startDist;
            zoomAt(pinch.midSvg, pinch.startScale * factor);
            return;
        }
        if (dragStart) {
            const p = toSvgPoint(e.clientX, e.clientY);
            const dx = p.x - dragStart.svgX;
            const dy = p.y - dragStart.svgY;
            if (Math.hypot(dx, dy) > 2) mapDragged = true;
            ({ tx, ty } = clampPan(scale, dragStart.tx + dx, dragStart.ty + dy));
            applyTransform();
        }
    });

    const endPointer = (e) => {
        activePointers.delete(e.pointerId);
        if (activePointers.size < 2) pinch = null;
        if (activePointers.size === 0) {
            dragStart = null;
            // Só some a flag depois do 'click' (que o navegador dispara logo
            // após o pointerup) já ter checado — senão o clique some junto.
            setTimeout(() => { mapDragged = false; }, 0);
        }
    };
    svg.addEventListener('pointerup', endPointer);
    svg.addEventListener('pointercancel', endPointer);

    return {
        // Ao selecionar uma cidade: some com os outros pinos (depois de
        // escolher, as outras cidades liberadas só competem visualmente com
        // a que importa agora) e centraliza + amplia o mapa nela — sem
        // isso, todas as cidades ficavam visíveis e o mapa no zoom do
        // Brasil inteiro, com o pino escolhido minúsculo.
        selectCityOnMap(cidadeMatch) {
            document.querySelectorAll('.radar-map-pin').forEach((pin) => {
                const isMatch = pin.dataset.cidade === cidadeMatch.cidade && pin.dataset.uf === cidadeMatch.uf;
                pin.classList.toggle('active', isMatch);
                pin.classList.toggle('radar-map-pin-hidden', !isMatch);
            });
            document.querySelectorAll('.radar-map-state').forEach((s) => {
                s.classList.toggle('active', s.dataset.uf === cidadeMatch.uf);
            });
            if (cidadeMatch.lat === null || cidadeMatch.lng === null) return;
            const p = projectLatLng(cidadeMatch.lat, cidadeMatch.lng);
            scale = Math.min(MAP_ZOOM_MAX, Math.max(MAP_ZOOM_MIN, 7));
            ({ tx, ty } = clampPan(scale, BRAZIL_MAP_SIZE / 2 - p.x * scale, BRAZIL_MAP_SIZE / 2 - p.y * scale));
            applyTransform();
            refreshPinRadii();
        },

        // "Limpar filtros" (Buscar tab) — desfaz o filtro acima: todos os
        // pinos de volta, zoom resetado.
        clearFiltro() {
            document.querySelectorAll('.radar-map-pin').forEach((pin) => {
                pin.classList.remove('active', 'radar-map-pin-hidden');
            });
            document.querySelectorAll('.radar-map-state').forEach((s) => s.classList.remove('active'));
            scale = 1; tx = 0; ty = 0;
            applyTransform();
            refreshPinRadii();
        }
    };
}

function renderRadarResults(resultsEl) {
    const buscaNome = (document.getElementById('radar-busca-nome')?.value || '').trim().toLowerCase();
    // Só considera dígito pra bater com CNPJ — buscar "123" não deveria
    // achar toda empresa cujo nome tenha um "1", um "2" e um "3" soltos.
    const buscaNomeDigitos = buscaNome.replace(/\D/g, '');
    const segmento = document.getElementById('radar-segmento')?.value.trim().toLowerCase() || '';
    const statusFiltro = document.querySelector('#radar-status-chips .radar-status-chip.active')?.dataset.status || '';
    const prioridade = document.getElementById('radar-prioridade')?.value || '';

    const porNome = buscaNome
        ? currentClientes.filter((c) =>
            String(c.nome || '').toLowerCase().includes(buscaNome) ||
            String(c.nomeFantasia || '').toLowerCase().includes(buscaNome) ||
            (buscaNomeDigitos && String(c.cnpj || '').includes(buscaNomeDigitos)))
        : currentClientes;
    const porSegmento = segmento
        ? porNome.filter((c) =>
            String(c.cnaeDescricao || '').toLowerCase().includes(segmento) ||
            String(c.segmento || '').toLowerCase().includes(segmento) ||
            String(c.cnaeCodigo || '').toLowerCase().includes(segmento))
        : porNome;
    // Os chips de status usam o total ANTES do filtro de status (senão só
    // mostraria 100% de um status só) — o filtro de status só afasta a
    // lista de cards abaixo, sem mudar a contagem de cada chip.
    renderStatusChips(porSegmento, statusFiltro);
    const porStatus = statusFiltro ? porSegmento.filter((c) => c.status === statusFiltro) : porSegmento;
    const filtered = prioridade ? porStatus.filter((c) => c.pontuacao?.prioridade === prioridade) : porStatus;

    if (RADAR_EMPRESA_MAP_ENABLED) renderEmpresaMapa(filtered, () => renderRadarResults(resultsEl));

    renderClienteCards(filtered, resultsEl, {
        emptyMessage: 'Nenhuma empresa encontrada.',
        onUpdated: () => renderRadarResults(resultsEl),
        showCountFallback: false
    });
}

// Chips de status (aba Buscar) com a contagem de cada um já embutida —
// substitui o texto solto que existia antes (buildStatusResumo), que agora
// só é usado pela aba Histórico. Reconstrói o HTML inteiro a cada chamada
// (cidade escolhida, filtro de nome/segmento mudou, chip clicado) pra
// contagem nunca ficar desatualizada; por isso o clique também precisa ser
// religado toda vez, já que o innerHTML antigo (com os listeners de antes)
// é descartado.
function renderStatusChips(list, activeStatus) {
    const wrap = document.getElementById('radar-status-chips');
    if (!wrap) return;
    const counts = { buscado: 0, ja_atendido: 0, recusado: 0, prospeccao_agendada: 0 };
    list.forEach((c) => { counts[c.status] = (counts[c.status] || 0) + 1; });
    const chips = [{ value: '', label: 'Todos', count: list.length }]
        .concat(Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label, count: counts[value] || 0 })));
    wrap.innerHTML = chips.map(({ value, label, count }) => {
        const cls = value ? (STATUS_CLASSES[value] || '').replace('status-pill', '').trim() : 'all';
        const icon = STATUS_CHIP_ICON[value] ? `${STATUS_CHIP_ICON[value]} ` : '';
        return `<button type="button" class="radar-status-chip ${cls}${activeStatus === value ? ' active' : ''}" data-status="${value}">${icon}${escapeHtml(label)} <span class="radar-status-chip-count">${count}</span></button>`;
    }).join('');
    wrap.querySelectorAll('.radar-status-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
            wrap.querySelectorAll('.radar-status-chip').forEach((b) => b.classList.toggle('active', b === btn));
            rerenderRadarList();
        });
    });
}

// Explica em português simples os critérios de scoreRadarCliente
// (lib/handlers/radar.js) — o vendedor via só o número final no cartão, sem
// saber o porquê. Pedido do usuário: "uma legenda de como é feita a score,
// apenas pros usuários entenderem".
function showScoreLegendModal() {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card" style="text-align:left;position:relative">
            <button type="button" class="radar-modal-close" id="radar-legenda-fechar" aria-label="Fechar">×</button>
            <h3 style="margin-top:0;padding-right:1.5rem">Como funciona a pontuação</h3>
            <p class="helper-text" style="text-align:left;margin:0 0 0.6rem">Cada empresa recebe de 0 a 100 pontos pra ajudar a decidir quem contatar primeiro. A soma vem de 5 critérios:</p>
            <ul class="radar-legenda-list">
                <li><strong>Porte / capital social</strong> (até 35 pts) — empresa maior tende a ter mais potencial.</li>
                <li><strong>Segmento prioritário</strong> (20 pts) — quando o segmento está na lista definida em Configurações.</li>
                <li><strong>Cidade prioritária</strong> (15 pts) — quando a cidade está na lista definida em Configurações.</li>
                <li><strong>Tempo sem contato</strong> (até 15 pts) — quanto mais tempo parada, mais pontos, pra ninguém ficar esquecida.</li>
                <li><strong>Chance de conversão</strong> (até 15 pts) — maior quando nunca foi contatada, ou foi indicada por alguém.</li>
            </ul>
            <p class="helper-text" style="text-align:left;margin:0 0 0.4rem"><strong>Alta</strong> = 70 a 100 · <strong>Média</strong> = 40 a 69 · <strong>Baixa</strong> = 0 a 39.</p>
            <p class="helper-text" style="text-align:left;margin:0">Empresa que já é cliente ou recusou a abordagem para de pontuar — aparece como <strong>Encerrada</strong>.</p>
        </div>
    `;
    document.body.appendChild(overlay);
    overlay.querySelector('#radar-legenda-fechar').addEventListener('click', () => overlay.remove());
}

// Mapa de verdade (Leaflet + tiles da MapTiler) com pins reais por empresa
// — Latitude/Longitude vêm do backfill de geocodificação via CNPJá (ver
// scripts/radar-geocoding-backfill.gs). Só entra empresa com coordenada
// resolvida ("sem_coordenada" e vazio ficam de fora). Cria/destrói a
// instância inteira a cada chamada (troca de cidade, filtro de
// status/segmento) — é simples e evita estado preso de uma instância
// Leaflet presa a um container recriado.
async function renderEmpresaMapa(clientes, onUpdated) {
    const _navOk = navegacaoAtiva();
    const wrap = document.getElementById('radar-empresa-map-wrap');
    if (!wrap) return;

    // Import dinâmico — só baixa/roda o peso do Leaflet quando o mapa por
    // empresa realmente vai renderizar (ver comentário no topo do arquivo).
    const [{ default: L }] = await Promise.all([import('leaflet'), import('leaflet.markercluster')]);
    if (!_navOk()) return;
    if (!document.getElementById('radar-empresa-map-wrap')) return;

    if (empresaMapInstance) {
        empresaMapInstance.remove();
        empresaMapInstance = null;
    }

    // Empresa sem coordenada própria ainda (backfill não chegou nela, ou a
    // CNPJá não tinha o dado) cai na coordenada da CIDADE escolhida em vez
    // de sumir do mapa — aproximado (todo mundo nessa situação cai no
    // mesmo pino, o cluster já resolve isso visualmente), mas melhor que
    // não aparecer. Só funciona se a cidade em si tiver Lat/Lng resolvida
    // (RadarCidadesDisponiveis); senão essas empresas continuam de fora,
    // igual antes.
    const cidadeLat = parseFloat(currentCidade?.lat);
    const cidadeLng = parseFloat(currentCidade?.lng);
    const temCidadeCoord = Number.isFinite(cidadeLat) && Number.isFinite(cidadeLng);

    const pontos = clientes.map((c) => {
        const lat = parseFloat(c.latitude), lng = parseFloat(c.longitude);
        if (Number.isFinite(lat) && Number.isFinite(lng)) return { c, lat, lng, aproximado: false };
        if (temCidadeCoord) return { c, lat: cidadeLat, lng: cidadeLng, aproximado: true };
        return null;
    }).filter(Boolean);

    if (pontos.length === 0) {
        wrap.innerHTML = '';
        return;
    }

    const comCoordenada = pontos.filter((p) => !p.aproximado).length;
    const porCidade = pontos.length - comCoordenada;
    const caption = `${comCoordenada} empresa(s) com localização exata` +
        (porCidade ? ` · ${porCidade} aproximada(s) pela cidade` : '');

    wrap.innerHTML = `
        <div class="card radar-empresa-map-card">
            <div class="radar-empresa-map-leaflet" id="radar-empresa-map-leaflet"></div>
            <p class="field-helper-text radar-empresa-map-caption">${caption}</p>
        </div>
    `;

    const map = L.map('radar-empresa-map-leaflet', { attributionControl: true });
    empresaMapInstance = map;

    L.tileLayer(`https://api.maptiler.com/maps/streets-v2/{z}/{x}/{y}.png?key=${MAPTILER_KEY}`, {
        tileSize: 512,
        zoomOffset: -1,
        maxZoom: 19,
        attribution: '© <a href="https://www.maptiler.com/copyright/" target="_blank">MapTiler</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap contributors</a>'
    }).addTo(map);

    const clusterGroup = L.markerClusterGroup({
        maxClusterRadius: 50,
        iconCreateFunction: (cluster) => {
            const markers = cluster.getAllChildMarkers();
            // Cor "mais prioritária" entre as empresas do cluster (não é
            // maioria estatística) — 1 buscado + 4 já_atendido continua
            // verde, porque o que importa pro vendedor é "tem oportunidade
            // aqui?", não qual status é mais comum no ponto.
            let best = markers[0].options.radarStatus;
            let bestPriority = STATUS_PRIORITY[best] ?? 9;
            markers.forEach((m) => {
                const pr = STATUS_PRIORITY[m.options.radarStatus] ?? 9;
                if (pr < bestPriority) { bestPriority = pr; best = m.options.radarStatus; }
            });
            return L.divIcon({
                html: `<div class="radar-leaflet-cluster" style="background:${STATUS_HEX[best] || STATUS_HEX.buscado}">${cluster.getChildCount()}</div>`,
                className: '',
                iconSize: L.point(34, 34)
            });
        }
    });

    pontos.forEach(({ c, lat, lng, aproximado }) => {
        // Pin aproximado (coordenada da cidade, não da empresa) fica mais
        // translúscido e com borda tracejada — sinal visual de "não confia
        // nesse ponto pra achar o endereço exato", sem precisar de um
        // segundo texto explicando (o tooltip completa isso no hover).
        const marker = L.circleMarker([lat, lng], {
            radius: aproximado ? 7 : 8,
            fillColor: STATUS_HEX[c.status] || STATUS_HEX.buscado,
            color: aproximado ? 'rgba(255,255,255,0.65)' : '#fff',
            weight: 2,
            fillOpacity: aproximado ? 0.55 : 1,
            dashArray: aproximado ? '2,2' : null,
            radarStatus: c.status
        });
        const nome = escapeHtml(c.nomeFantasia || c.nome || 'Empresa');
        marker.bindTooltip(aproximado ? `${nome} (localização aproximada da cidade)` : nome);
        marker.on('click', () => openRadarDetailCard(c, onUpdated));
        clusterGroup.addLayer(marker);
    });

    map.addLayer(clusterGroup);
    // maxZoom evita esticar demais quando sobra 1 empresa só (fitBounds num
    // ponto único zoom pra rua/quintal, bem mais perto do que faz sentido).
    map.fitBounds(clusterGroup.getBounds(), { padding: [24, 24], maxZoom: 16 });
    map.invalidateSize();
}

// Contagem por status pra dar noção de oportunidade num olhar só (esse é
// literalmente o objetivo do Radar — priorizar quem nunca foi contatado).
// Só a aba Histórico ainda usa esse texto — a aba Buscar mostra a mesma
// contagem embutida nos chips de status (ver renderStatusChips).
function buildStatusResumo(list) {
    if (!list.length) return '';
    const counts = { buscado: 0, ja_atendido: 0, recusado: 0, prospeccao_agendada: 0 };
    list.forEach((c) => { counts[c.status] = (counts[c.status] || 0) + 1; });
    return `<p class="page-subtitle radar-status-resumo" style="margin-bottom:0.5rem">` +
        `${list.length} empresa(s) — ${counts.buscado} nunca contatada(s) · ${counts.ja_atendido} já cliente(s) · ` +
        `${counts.recusado} recusaram · ${counts.prospeccao_agendada} agendada(s)</p>`;
}

function rerenderRadarList() {
    const el = document.getElementById('radar-results');
    if (el) renderRadarResults(el);
}

// Compartilhado entre a aba Buscar e a aba Histórico — mesma ordenação por
// prioridade de contato, só muda a lista de entrada e o callback de refresh
// pós-ação. showCountFallback:false (aba Buscar) porque a contagem já
// aparece nos chips de status (renderStatusChips) — a aba Histórico não tem
// esses chips, então continua mostrando a linha "N empresa(s)".
function renderClienteCards(list, resultsEl, { emptyMessage, onUpdated, resumoHtml = '', showCountFallback = true }) {
    if (list.length === 0) {
        resultsEl.innerHTML = `${resumoHtml}<div class="empty-state"><span class="empty-state-icon">🔍</span><p>${escapeHtml(emptyMessage)}</p></div>`;
        return;
    }

    const sorted = [...list].sort((a, b) => (b.pontuacao?.score || 0) - (a.pontuacao?.score || 0) || (STATUS_PRIORITY[a.status] ?? 9) - (STATUS_PRIORITY[b.status] ?? 9));

    resultsEl.innerHTML = `
        ${resumoHtml || (showCountFallback ? `<p class="page-subtitle" style="margin-bottom:0.5rem">${list.length} empresa(s)</p>` : '')}
        <div class="radar-cliente-list">${sorted.map((c) => {
            const prioridade = String(c.pontuacao?.prioridade || '').toLowerCase();
            const scoreTexto = c.pontuacao?.prioridade === 'Encerrada'
                ? 'Encerrada'
                : `${c.pontuacao?.score || 0} · ${c.pontuacao?.prioridade || 'Baixa'}`;
            return `
            <button type="button" class="radar-cliente-card radar-cliente-card-status-${c.status}${reservaAtiva(c) ? ' radar-cliente-card-reservado' : ''}" data-radar-id="${escapeHtml(c.id)}">
                <span class="radar-cliente-avatar">${escapeHtml(iniciais(c.nomeFantasia || c.nome))}</span>
                <span class="radar-cliente-body">
                    <span class="radar-cliente-top">
                        <span class="radar-cliente-name">${escapeHtml(c.nomeFantasia || c.nome || 'Empresa')}</span>
                        <span class="radar-score-pill radar-score-${prioridade}">${escapeHtml(scoreTexto)}</span>
                    </span>
                    <span class="radar-cliente-meta">
                        ${c.nomeFantasia && c.nome && c.nomeFantasia !== c.nome ? escapeHtml(c.nome) + ' · ' : ''}${c.telefone ? '📞 ' + escapeHtml(c.telefone) + ' · ' : ''}${escapeHtml(cidadeLabel(c))}
                    </span>
                    <span class="radar-cliente-tags">
                        <span class="radar-cliente-tag radar-cliente-tag-status">${escapeHtml(STATUS_LABELS[c.status] || c.status)}</span>
                        ${c.status === 'recusado' && c.statusRetornoPrevisto
                            ? `<span class="radar-cliente-tag">Retornar em: ${escapeHtml(c.statusRetornoPrevisto)}</span>`
                            : ''}
                        ${c.status === 'recusado' && c.statusPor
                            ? `<span class="radar-cliente-tag">Recusado por ${escapeHtml(c.statusPor)}${c.statusData ? ' em ' + escapeHtml(c.statusData) : ''}</span>`
                            : ''}
                        ${c.status === 'ja_atendido' && c.statusPor
                            ? `<span class="radar-cliente-tag">Marcado como cliente por ${escapeHtml(c.statusPor)}${c.statusData ? ' em ' + escapeHtml(c.statusData) : ''}</span>`
                            : ''}
                        ${c.status === 'ja_atendido' && c.indicadoPor
                            ? `<span class="radar-cliente-tag">Indicado por ${escapeHtml(c.indicadoPor)}</span>`
                            : ''}
                        ${reservaAtiva(c)
                            ? `<span class="radar-cliente-tag radar-cliente-tag-lock">🔒 Reservado por ${escapeHtml(c.reservadoPor)} até ${escapeHtml(c.reservadoAte)}</span>`
                            : ''}
                    </span>
                </span>
            </button>
        `; }).join('')}</div>
    `;

    resultsEl.querySelectorAll('[data-radar-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const cliente = list.find((c) => String(c.id) === btn.dataset.radarId);
            if (cliente) openRadarDetailCard(cliente, onUpdated);
        });
    });
}

function updateHistoricoScopeLabel() {
    const label = document.getElementById('radar-historico-scope-label');
    const btn = document.getElementById('radar-historico-scope-btn');
    if (!label || !btn) return;
    if (historicoScopeAll) {
        label.textContent = 'Mostrando empresas de todas as cidades.';
        btn.style.display = 'none';
    } else if (currentCidade) {
        label.textContent = `Mostrando empresas de ${cidadeLabel(currentCidade)}.`;
        btn.style.display = '';
    } else {
        label.textContent = 'Escolha uma cidade na aba Buscar, ou veja todas as cidades.';
        btn.style.display = '';
    }
}

function loadHistorico() {
    updateHistoricoScopeLabel();
    wireSearchCardToggle('radar-historico-search-toggle', 'radar-historico-search-body');
    const buscaNomeInput = document.getElementById('radar-historico-busca-nome');
    const statusSelect = document.getElementById('radar-historico-status');
    buscaNomeInput?.addEventListener('input', () => renderHistoricoResults());
    statusSelect?.addEventListener('change', () => renderHistoricoResults());
    document.getElementById('radar-historico-scope-btn')?.addEventListener('click', () => {
        // Já está tudo em todasEmpresas — só troca o escopo e re-renderiza,
        // sem chamada nenhuma ao servidor (antes buscava de novo aqui).
        historicoScopeAll = true;
        updateHistoricoScopeLabel();
        renderHistoricoResults();
    });
    document.getElementById('radar-historico-limpar-filtros')?.addEventListener('click', () => {
        if (buscaNomeInput) buscaNomeInput.value = '';
        if (statusSelect) statusSelect.value = 'todos';
        renderHistoricoResults();
    });
    renderHistoricoResults();
}

async function renderHistoricoResults() {
    const _navOk = navegacaoAtiva();
    const resultsEl = document.getElementById('radar-historico-results');
    if (!resultsEl) return;

    if (historicoScopeAll && !todasEmpresas) {
        resultsEl.innerHTML = loadingState('📡', 'Carregando todas as cidades...');
        await carregarTodasEmpresas();
        if (!_navOk()) return;
        // A tela pode ter mudado de aba enquanto essa promise resolvia.
        if (!document.getElementById('radar-historico-results')) return;
    }
    const source = historicoScopeAll ? todasEmpresas : currentClientes;

    if (!historicoScopeAll && !currentCidade) {
        resultsEl.innerHTML = `<div class="empty-state"><span class="empty-state-icon">🕘</span><p>Nenhuma cidade selecionada ainda.</p></div>`;
        return;
    }

    const buscaNome = (document.getElementById('radar-historico-busca-nome')?.value || '').trim().toLowerCase();
    const buscaNomeDigitos = buscaNome.replace(/\D/g, '');
    const porNome = buscaNome
        ? source.filter((c) =>
            String(c.nome || '').toLowerCase().includes(buscaNome) ||
            String(c.nomeFantasia || '').toLowerCase().includes(buscaNome) ||
            (buscaNomeDigitos && String(c.cnpj || '').includes(buscaNomeDigitos)))
        : source;
    const status = document.getElementById('radar-historico-status')?.value || 'todos';
    const filtered = status === 'todos' ? porNome : porNome.filter((c) => c.status === status);

    renderClienteCards(filtered, resultsEl, {
        emptyMessage: 'Nenhuma empresa encontrada.',
        onUpdated: () => renderHistoricoResults()
    });
}

// Aba "Cidades" (admin) — atribui cada cidade liberada a uma equipe
// inteira, um vendedor específico, ou deixa sem restrição (visível pra todo
// mundo, comportamento de sempre — ver cidadeAcessivel no backend, que
// revalida tudo de novo, não confia só nesse filtro de tela).
let cidadesAdminCache = []; // último resultado — reaplica o filtro de texto sem recarregar
let vendedoresAdminCache = [];

async function loadCidadesAdmin() {
    const el = document.getElementById('radar-cidades-admin-results');
    if (!el) return;
    let cidadesResult, adminResult;
    try {
        [cidadesResult, adminResult] = await Promise.all([
            callAPI('getRadarCidadesAdmin', { user: state.currentUser }),
            callAPI('getAdminData', { user: state.currentUser })
        ]);
    } catch (e) {
        el.innerHTML = `<p class="error-message">Erro ao carregar cidades: ${escapeHtml(e.message || 'falha de conexão')}.</p>`;
        return;
    }
    if (cidadesResult.status !== 'success') {
        el.innerHTML = `<p class="error-message">${escapeHtml(cidadesResult.message || 'Erro ao carregar cidades.')}</p>`;
        return;
    }
    cidadesAdminCache = cidadesResult.cidades || [];
    vendedoresAdminCache = adminResult.status === 'success' ? (adminResult.data.users || []) : [];

    document.getElementById('radar-cidades-filtro')?.addEventListener('input', () => renderCidadesAdminList());
    renderCidadesAdminList();
}

function renderCidadesAdminList() {
    const el = document.getElementById('radar-cidades-admin-results');
    if (!el) return;
    const filtro = (document.getElementById('radar-cidades-filtro')?.value || '').trim().toLowerCase();
    const cidades = cidadesAdminCache
        .filter((c) => !filtro || cidadeLabel(c).toLowerCase().includes(filtro))
        .sort((a, b) => cidadeLabel(a).localeCompare(cidadeLabel(b)));

    if (cidades.length === 0) {
        el.innerHTML = `<div class="empty-state"><span class="empty-state-icon">📍</span><p>Nenhuma cidade encontrada.</p></div>`;
        return;
    }

    // Admin fica de fora das opções — já enxerga tudo sempre (ver
    // cidadeAcessivel), restringir uma cidade "pra ele" não faz sentido, e
    // a Gerencia de conta admin costuma ser só um valor de preenchimento
    // (ex.: "Admin"), não uma equipe de vendas de verdade.
    const vendedoresSelecionaveis = vendedoresAdminCache.filter((u) =>
        String(u.Perfil || u.perfil || '').trim().toLowerCase() !== 'admin');
    const gerencias = Array.from(new Set(
        vendedoresSelecionaveis.map((u) => String(u.Gerencia || u.gerencia || '').trim()).filter(Boolean)
    )).sort();

    el.innerHTML = `
        <div class="visits-list">${cidades.map((c) => {
            const restritaVendedor = c.restritaVendedorEmail;
            const restritaGerencia = c.restritaGerencia;
            const currentValue = restritaGerencia ? `gerencia:${restritaGerencia}` : restritaVendedor ? 'vendedores' : '';
            const nomesVendedores = (c.restritaVendedorNome || '').split(',').map((n) => n.trim()).filter(Boolean);
            const emailsVendedoresAtuais = (restritaVendedor || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
            const badge = restritaVendedor
                ? `Vendedor(es): ${nomesVendedores.join(', ') || restritaVendedor}`
                : restritaGerencia
                    ? `Equipe: ${restritaGerencia}`
                    : 'Todos';
            return `
                <div class="proposal-card" style="cursor:default;text-align:left">
                    <div class="visit-card-header">
                        <strong>${escapeHtml(cidadeLabel(c))}</strong>
                        <span class="status-pill">${escapeHtml(badge)}</span>
                    </div>
                    <select class="radar-cidade-restricao-select" data-cidade="${escapeHtml(c.cidade)}" data-uf="${escapeHtml(c.uf)}" style="margin-top:0.5rem">
                        <option value="" ${currentValue === '' ? 'selected' : ''}>Todos (sem restrição)</option>
                        ${gerencias.length ? `<optgroup label="Equipe">${gerencias.map((g) => `<option value="gerencia:${escapeHtml(g)}" ${currentValue === `gerencia:${g}` ? 'selected' : ''}>${escapeHtml(g)}</option>`).join('')}</optgroup>` : ''}
                        <option value="vendedores" ${currentValue === 'vendedores' ? 'selected' : ''}>Vendedores específicos...</option>
                    </select>
                    <div class="radar-cidade-vendedores-check" data-cidade="${escapeHtml(c.cidade)}" data-uf="${escapeHtml(c.uf)}" style="margin-top:0.6rem${restritaVendedor ? '' : ';display:none'}">
                        <div class="radar-cidade-vendedores-list">
                            ${vendedoresSelecionaveis
                                .map((u) => ({ email: u.EmailLogin || u.emailLogin || '', nome: u.NomeVendedor || u.nomeVendedor || (u.EmailLogin || u.emailLogin || '') }))
                                .filter((u) => u.email)
                                .map((u) => ({ ...u, checked: emailsVendedoresAtuais.includes(u.email.trim().toLowerCase()) }))
                                // Quem já está marcado sobe pro topo — sem isso, achar quem
                                // está atribuído numa cidade com muitos vendedores exigia
                                // rolar a caixinha inteira procurando (ver print do usuário).
                                .sort((a, b) => (b.checked - a.checked) || a.nome.localeCompare(b.nome))
                                .map((u) => `<label class="radar-cidade-vendedor-check-item"><input type="checkbox" style="width:auto;min-height:0;accent-color:var(--primary)" value="${escapeHtml(u.email)}" data-nome="${escapeHtml(u.nome)}" ${u.checked ? 'checked' : ''}> ${escapeHtml(u.nome)}</label>`)
                                .join('')}
                        </div>
                        <button type="button" class="mini-button radar-cidade-vendedores-salvar" style="margin-top:0.5rem">Salvar vendedores</button>
                    </div>
                </div>
            `;
        }).join('')}</div>
    `;

    el.querySelectorAll('.radar-cidade-restricao-select').forEach((select) => {
        select.addEventListener('change', async () => {
            const card = select.closest('.proposal-card');
            const checklistEl = card.querySelector('.radar-cidade-vendedores-check');
            if (select.value === 'vendedores') {
                // Só revela a lista de caixinhas — salva quando clicar em
                // "Salvar vendedores" (dá pra marcar vários antes de salvar).
                checklistEl.style.display = '';
                return;
            }
            checklistEl.style.display = 'none';
            const cidade = select.dataset.cidade;
            const uf = select.dataset.uf;
            const [tipo, valor] = select.value ? select.value.split(':') : ['todos', ''];
            const payload = { user: state.currentUser, cidade, uf, tipo: tipo || 'todos' };
            if (tipo === 'gerencia') payload.gerencia = valor;
            select.disabled = true;
            const result = await callAPI('setCidadeRestricao', payload);
            select.disabled = false;
            if (result.status === 'success') {
                const c = cidadesAdminCache.find((x) => x.cidade === cidade && x.uf === uf);
                if (c) {
                    c.restritaGerencia = tipo === 'gerencia' ? valor : '';
                    c.restritaVendedorEmail = '';
                    c.restritaVendedorNome = '';
                }
                showToast('Cidade atualizada.');
                renderCidadesAdminList();
            } else {
                showToast(result.message || 'Não foi possível salvar.', true);
            }
        });
    });

    el.querySelectorAll('.radar-cidade-vendedores-salvar').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const checklistEl = btn.closest('.radar-cidade-vendedores-check');
            const cidade = checklistEl.dataset.cidade;
            const uf = checklistEl.dataset.uf;
            const checked = Array.from(checklistEl.querySelectorAll('input[type="checkbox"]:checked'));
            if (checked.length === 0) {
                showToast('Marque pelo menos um vendedor, ou escolha "Todos" no seletor acima.', true);
                return;
            }
            const vendedorEmails = checked.map((cb) => cb.value);
            const vendedorNomes = checked.map((cb) => cb.dataset.nome);
            setSaving(true, btn, 'Salvando...');
            const result = await callAPI('setCidadeRestricao', {
                user: state.currentUser, cidade, uf, tipo: 'vendedor', vendedorEmails, vendedorNomes
            });
            setSaving(false, btn);
            if (result.status === 'success') {
                const c = cidadesAdminCache.find((x) => x.cidade === cidade && x.uf === uf);
                if (c) {
                    c.restritaGerencia = '';
                    c.restritaVendedorEmail = vendedorEmails.join(',');
                    c.restritaVendedorNome = vendedorNomes.join(',');
                }
                showToast('Cidade atualizada.');
                renderCidadesAdminList();
            } else {
                showToast(result.message || 'Não foi possível salvar.', true);
            }
        });
    });
}

// Aba "Meus Clientes" — pessoal pro vendedor/gerente (só o próprio email);
// admin vê a base inteira (quem tem o quê agora) — o email dele nunca tem
// reserva/carteira própria, então "meus clientes" pra ele só faz sentido
// como a visão consolidada de toda a equipe. Calculado em cima de
// todasEmpresas (já carregado na abertura da tela), sem chamada ao servidor
// — reflete na hora qualquer ação que o próprio usuário acabou de tomar.
async function loadMeusClientes() {
    const el = document.getElementById('radar-meus-clientes-results');
    if (!el) return;
    if (!todasEmpresas) {
        el.innerHTML = loadingState('📡', 'Carregando...');
        await carregarTodasEmpresas();
        if (!document.getElementById('radar-meus-clientes-results')) return;
    }

    const isAdmin = String(state.currentUser?.profile || '').trim().toLowerCase() === 'admin';
    const email = String(state.currentUser?.email || '').trim().toLowerCase();

    const emProspeccaoTodos = todasEmpresas.filter((c) => reservaAtiva(c));
    const carteiraTodos = todasEmpresas.filter((c) => c.status === 'ja_atendido');

    const emProspeccao = isAdmin ? emProspeccaoTodos
        : emProspeccaoTodos.filter((c) => String(c.reservadoPorEmail || '').trim().toLowerCase() === email);
    const carteira = isAdmin ? carteiraTodos
        : carteiraTodos.filter((c) => String(c.indicadoPorEmail || '').trim().toLowerCase() === email);

    const clientRow = (c, subtitle) => `
        <div class="proposal-card" style="cursor:default">
            <div class="visit-card-header">
                <strong>${escapeHtml(c.nomeFantasia || c.nome || 'Empresa')}</strong>
                <span class="${STATUS_CLASSES[c.status] || 'status-pill'}">${escapeHtml(STATUS_LABELS[c.status] || c.status)}</span>
            </div>
            <div class="proposal-meta">
                <span>${escapeHtml(cidadeLabel(c))}</span>
                <span>${escapeHtml(subtitle)}</span>
            </div>
        </div>
    `;

    el.innerHTML = `
        <div class="radar-print-header">
            <h2>Meus Clientes — Radar de Clientes</h2>
            <p>Gerado por ${escapeHtml(state.currentUser?.name || '')} em ${new Date().toLocaleDateString('pt-BR')}</p>
        </div>
        <div class="report-section">
            <h3>📌 Resumo${isAdmin ? ' — toda a equipe' : ''}</h3>
            <div class="report-kpi-row">
                <div class="report-kpi${emProspeccao.length ? ' report-kpi-alert' : ''}"><strong>${emProspeccao.length}</strong><span>Em prospecção agora</span></div>
                <div class="report-kpi"><strong>${carteira.length}</strong><span>Carteira (já é cliente)</span></div>
            </div>
        </div>
        <div class="report-section">
            <h3>🔒 Em prospecção agora</h3>
            ${emProspeccao.length
                ? `<div class="visits-list">${emProspeccao.map((c) => clientRow(c,
                    isAdmin ? `${c.reservadoPor || '-'} · até ${c.reservadoAte || '-'}` : `Reservado até ${c.reservadoAte || '-'}`
                )).join('')}</div>`
                : `<p class="page-subtitle">Nenhuma empresa reservada no momento.</p>`}
        </div>
        <div class="report-section">
            <h3>💼 ${isAdmin ? 'Carteira da equipe' : 'Minha carteira'}</h3>
            ${carteira.length
                ? `<div class="visits-list">${carteira.map((c) => clientRow(c,
                    isAdmin ? `${c.indicadoPor || c.statusPor || '-'}${c.statusData ? ' · desde ' + c.statusData : ''}`
                        : (c.statusData ? `Cliente desde ${c.statusData}` : 'Já é cliente')
                )).join('')}</div>`
                : `<p class="page-subtitle">Nenhum cliente fechado registrado ainda.</p>`}
        </div>
    `;
}

// Bloco D1 — quem está usando o Radar (1 linha por usuário, ver
// handleRegistrarAcessoRadar/handleGetRadarAcessos). Filtrado por perfil
// já vem pronto do backend (vendedor só a própria linha, gerente a
// equipe, admin tudo).
async function loadAcessos() {
    const el = document.getElementById('radar-acessos-results');
    if (!el) return;
    // Sem try/catch, uma falha de rede/timeout deixava a tela presa em
    // "Carregando..." pra sempre — o erro nunca chegava a substituir o
    // placeholder inicial do template.
    let result;
    try {
        result = await callAPI('getRadarAcessos', { user: state.currentUser });
    } catch (e) {
        el.innerHTML = `<p class="error-message">Erro ao carregar acessos: ${escapeHtml(e.message || 'falha de conexão')}.</p>`;
        return;
    }
    if (result.status !== 'success') {
        el.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Erro ao carregar acessos.')}</p>`;
        return;
    }
    const acessos = result.acessos || [];
    if (acessos.length === 0) {
        el.innerHTML = `<div class="empty-state"><span class="empty-state-icon">📋</span><p>Nenhum acesso registrado ainda.</p></div>`;
        return;
    }
    const totalAcessosSoma = acessos.reduce((sum, a) => sum + (a.totalAcessos || 0), 0);
    el.innerHTML = `
        <div class="radar-print-header">
            <h2>Acessos — Radar de Clientes</h2>
            <p>Gerado por ${escapeHtml(state.currentUser?.name || '')} em ${new Date().toLocaleDateString('pt-BR')}</p>
        </div>
        <div class="report-section">
            <h3>👥 Quem usa o Radar</h3>
            <div class="report-kpi-row">
                <div class="report-kpi"><strong>${acessos.length}</strong><span>Usuário(s)</span></div>
                <div class="report-kpi"><strong>${totalAcessosSoma}</strong><span>Acessos no total</span></div>
            </div>
        </div>
        <div class="visits-list">${acessos.map((a) => `
            <div class="proposal-card" style="cursor:default">
                <div class="visit-card-header">
                    <strong>${escapeHtml(a.nome || a.email)}</strong>
                    <span class="status-pill">${a.totalAcessos} acesso(s)</span>
                </div>
                <div class="proposal-meta">
                    <span>${escapeHtml(a.gerencia || '-')}</span>
                    <span>Último: ${escapeHtml(a.ultimoAcesso || '-')}</span>
                </div>
            </div>
        `).join('')}</div>
    `;
}

// Bloco D2 — retrato da base (total, quebra por status/segmento — igual
// pra todo mundo) + quem está reservado com o quê agora (filtrado por
// perfil, ver handleGetRadarPanorama).
async function loadPanorama() {
    const el = document.getElementById('radar-panorama-results');
    if (!el) return;
    let result;
    try {
        result = await callAPI('getRadarPanorama', { user: state.currentUser });
    } catch (e) {
        el.innerHTML = `<p class="error-message">Erro ao carregar o panorama: ${escapeHtml(e.message || 'falha de conexão')}.</p>`;
        return;
    }
    if (result.status !== 'success') {
        el.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Erro ao carregar o panorama.')}</p>`;
        return;
    }
    const totalEmpresas = result.totalEmpresas || 0;
    const porStatus = result.porStatus || {};
    const segmentos = result.segmentos || [];
    const totalTrabalhando = result.totalTrabalhando || 0;
    const reservas = result.reservas || [];

    el.innerHTML = `
        <div class="radar-print-header">
            <h2>Panorama — Radar de Clientes</h2>
            <p>Gerado por ${escapeHtml(state.currentUser?.name || '')} em ${new Date().toLocaleDateString('pt-BR')}</p>
        </div>
        <div class="report-section">
            <h3>📊 Base de empresas</h3>
            <div class="report-kpi-row">
                <div class="report-kpi"><strong>${totalEmpresas}</strong><span>Empresas na base</span></div>
                <div class="report-kpi${totalTrabalhando ? ' report-kpi-alert' : ''}"><strong>${totalTrabalhando}</strong><span>Em prospecção agora</span></div>
            </div>
            <p class="report-subtitle">Por status</p>
            <div class="report-bar-list">
                ${Object.entries(STATUS_LABELS).map(([value, label]) =>
                    reportBar(label, porStatus[value] || 0, totalEmpresas, STATUS_HEX[value])
                ).join('')}
            </div>
        </div>
        <div class="report-section">
            <h3>🏷️ Segmentos${segmentos.length ? ` (top ${segmentos.length})` : ''}</h3>
            ${segmentos.length ? `
                <div class="report-bar-list">${segmentos.map((s) => reportBar(s.segmento, s.total, totalEmpresas)).join('')}</div>
            ` : `<p class="page-subtitle">Sem dados de segmento ainda.</p>`}
        </div>
        <div class="report-section">
            <h3>🔒 Quem está trabalhando agora</h3>
            <div class="report-kpi-row">
                <div class="report-kpi"><strong>${reservas.length}</strong><span>Reserva(s) ativa(s)</span></div>
            </div>
            ${reservas.length ? `
                <div class="visits-list">${reservas.map((r) => `
                    <div class="proposal-card" style="cursor:default">
                        <div class="visit-card-header">
                            <strong>${escapeHtml(r.nome || 'Empresa')}</strong>
                            <span class="${STATUS_CLASSES[r.status] || 'status-pill'}">${escapeHtml(STATUS_LABELS[r.status] || r.status)}</span>
                        </div>
                        <div class="proposal-meta">
                            <span>${escapeHtml(r.reservadoPor || '-')}</span>
                            <span>${escapeHtml(cidadeLabel(r))} · até ${escapeHtml(r.reservadoAte || '-')}</span>
                        </div>
                    </div>
                `).join('')}</div>
            ` : `<p class="page-subtitle">Nenhuma reserva ativa no momento.</p>`}
        </div>
    `;
}

// Mesma fórmula/estrutura de reportBar (report.js) — duplicada de
// propósito em vez de importada: são páginas sem relação nenhuma, uma
// dependência cruzada só pra uma função de 3 linhas não compensa. Cor
// opcional (sem ela, cai no azul padrão de --primary via .report-bar-fill).
function reportBar(label, value, total, color) {
    const pct = total ? Math.round((value / total) * 100) : 0;
    return `
        <div class="report-bar-row">
            <span class="report-bar-label">${escapeHtml(label)}</span>
            <div class="report-bar-track"><div class="report-bar-fill" style="width:${pct}%${color ? ';background:' + color : ''}"></div></div>
            <span class="report-bar-value">${value}</span>
        </div>
    `;
}

// Junta Endereco/Numero/Complemento/Bairro/Cep (colunas separadas na
// planilha, fiel ao CSV) numa única linha legível pro card de detalhe.
function formatEndereco(c) {
    const parts = [];
    if (c.endereco) parts.push(c.numero ? `${c.endereco}, ${c.numero}` : c.endereco);
    if (c.complemento) parts.push(c.complemento);
    if (c.bairro) parts.push(c.bairro);
    if (c.cep) parts.push(`CEP ${c.cep}`);
    return parts.join(' - ');
}

// Porte/CapitalSocial vêm da CNPJá (ver scripts/radar-geocoding-backfill.gs)
// — nem sempre presentes (empresa pode já ter sido geocodificada antes
// desses 2 campos existirem, ou a CNPJá pode não ter o dado).
function formatPorteCapital(c) {
    const parts = [];
    if (c.porte) parts.push(c.porte);
    const capital = Number(c.capitalSocial);
    if (c.capitalSocial && !Number.isNaN(capital)) {
        parts.push('Capital social: ' + capital.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }));
    }
    return parts.join(' · ');
}

// XX.XXX.XXX/XXXX-XX — só formatação visual pro card; o valor salvo
// continua só dígitos (é a chave de dedup da importação de CSV). 13
// dígitos (em vez de 14) é sinal de zero à esquerda comido — mesmo tipo de
// bug já visto nessa sessão (Sheets convertendo a célula pra número em vez
// de manter texto); reconstrói o zero antes de formatar.
function formatCnpj(cnpj) {
    let d = String(cnpj || '').replace(/\D/g, '');
    // Sheets pode ter comido mais de 1 zero à esquerda (visto na prática:
    // um CNPJ apareceu com só 12 dígitos, não 13) — completa com zero até
    // 14 em vez de tratar só o caso de faltar exatamente 1.
    if (d.length > 0 && d.length < 14) d = d.padStart(14, '0');
    if (d.length !== 14) return cnpj || '';
    return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12, 14)}`;
}

// Link direto pro Google Maps a partir do endereço já formatado — esquema
// de URL público do Google (não precisa de chave de API), abre o app no
// celular (se instalado) ou maps.google.com no navegador.
function googleMapsUrl(endereco) {
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(endereco);
}

// CNPJ "ATIVA" é o normal, sem destaque — qualquer outra coisa (BAIXADA,
// INAPTA, SUSPENSA, NULA) é sinal de alerta pro vendedor não perder tempo
// prospectando uma empresa que talvez nem exista mais.
function situacaoAlerta(situacao) {
    const s = String(situacao || '').trim().toUpperCase();
    return s !== '' && s !== 'ATIVA';
}

function openRadarDetailCard(cliente, onUpdated) {
    const refresh = onUpdated || rerenderRadarList;
    const endereco = formatEndereco(cliente);
    const bloqueada = reservaAtivaDeOutro(cliente);
    const temReserva = reservaAtiva(cliente);
    const reservaMinha = temReserva && cliente.reservadoPorEmail === state.currentUser?.email;
    const isAdmin = String(state.currentUser?.profile || '').trim().toLowerCase() === 'admin';
    const porteCapital = formatPorteCapital(cliente);
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card" style="text-align:left;position:relative">
            <button type="button" class="radar-modal-close" id="radar-btn-fechar" aria-label="Fechar">×</button>
            <h3 style="margin-top:0;padding-right:1.5rem">${escapeHtml(cliente.nomeFantasia || cliente.nome || 'Empresa')}</h3>
            ${cliente.nomeFantasia && cliente.nome && cliente.nomeFantasia !== cliente.nome
                ? `<p class="helper-text" style="margin:0 0 0.5rem;text-align:left">${escapeHtml(cliente.nome)}</p>` : ''}
            ${cliente.cnpj ? `<p class="helper-text" style="text-align:left;margin:0 0 0.25rem">${escapeHtml(formatCnpj(cliente.cnpj))}</p>` : ''}
            ${cliente.situacaoCadastral ? `<p class="helper-text" style="text-align:left;margin:0 0 0.25rem${situacaoAlerta(cliente.situacaoCadastral) ? ';color:#b91c1c;font-weight:600' : ''}">${escapeHtml(cliente.situacaoCadastral)}</p>` : ''}
            <p class="helper-text" style="text-align:left;margin:0 0 0.25rem">${escapeHtml(cidadeLabel(cliente))}</p>
            <p class="helper-text" style="text-align:left;margin:0 0 0.25rem">${escapeHtml(cliente.cnaeDescricao || '-')}${cliente.cnaeCodigo ? ` (${escapeHtml(cliente.cnaeCodigo)})` : ''}</p>
            ${cliente.segmento ? `<p class="helper-text" style="text-align:left;margin:0 0 0.25rem">${escapeHtml(cliente.segmento)}</p>` : ''}
            ${porteCapital ? `<p class="helper-text" style="text-align:left;margin:0 0 0.25rem">${escapeHtml(porteCapital)}</p>` : ''}
            ${cliente.dataAbertura ? `<p class="helper-text" style="text-align:left;margin:0 0 0.25rem">Aberta em ${escapeHtml(cliente.dataAbertura)}</p>` : ''}
            ${endereco ? `<p class="helper-text" style="text-align:left;margin:0 0 0.25rem">📍 <a href="${googleMapsUrl(endereco)}" target="_blank" rel="noopener">${escapeHtml(endereco)}</a></p>` : ''}
            ${cliente.telefone ? `<p class="helper-text" style="text-align:left;margin:0 0 0.25rem">📞 <a href="tel:${escapeHtml(cliente.telefone.replace(/\D/g, ''))}">${escapeHtml(cliente.telefone)}</a></p>` : ''}
            ${cliente.email ? `<p class="helper-text" style="text-align:left;margin:0 0 0.25rem">✉️ <a href="mailto:${escapeHtml(cliente.email)}">${escapeHtml(cliente.email)}</a></p>` : ''}
            ${cliente.dataBusca ? `<p class="helper-text" style="text-align:left;margin:0 0 0.85rem;font-size:0.78rem;opacity:0.8">Dados consultados em ${escapeHtml(cliente.dataBusca)}</p>` : ''}
            <div class="radar-score-detail"><strong>Prioridade: ${escapeHtml(cliente.pontuacao?.prioridade || 'Baixa')} · ${escapeHtml(cliente.pontuacao?.score || 0)}/100</strong><br><span>${escapeHtml((cliente.pontuacao?.detalhes || []).join(' · '))}</span></div>
            <span class="${STATUS_CLASSES[cliente.status] || 'status-pill'}" style="margin-bottom:1rem;display:inline-block">${escapeHtml(STATUS_LABELS[cliente.status] || cliente.status)}</span>
            ${cliente.status === 'recusado' && cliente.statusPor
                ? `<p class="helper-text" style="text-align:left;margin:0 0 0.5rem">Recusado por ${escapeHtml(cliente.statusPor)}${cliente.statusData ? ' em ' + escapeHtml(cliente.statusData) : ''}</p>` : ''}
            ${cliente.status === 'recusado' && cliente.statusMotivo
                ? `<p class="helper-text" style="text-align:left;margin:0 0 0.5rem">Motivo: ${escapeHtml(cliente.statusMotivo)}</p>` : ''}
            ${cliente.status === 'recusado' && cliente.statusRetornoPrevisto
                ? `<p class="helper-text" style="text-align:left;margin:0 0 0.5rem">Retornar em: ${escapeHtml(cliente.statusRetornoPrevisto)}</p>` : ''}
            ${cliente.status === 'ja_atendido' && cliente.statusPor
                ? `<p class="helper-text" style="text-align:left;margin:0 0 0.5rem">Marcado como cliente por ${escapeHtml(cliente.statusPor)}${cliente.statusData ? ' em ' + escapeHtml(cliente.statusData) : ''}</p>` : ''}
            ${cliente.status === 'ja_atendido'
                ? `<p class="helper-text" style="text-align:left;margin:0 0 0.5rem">${cliente.indicadoPor ? `Indicado por ${escapeHtml(cliente.indicadoPor)}` : 'Sem indicação registrada'}${isAdmin ? ` · <button type="button" class="section-link-button" id="radar-btn-editar-indicacao">Alterar</button>` : ''}</p>`
                : ''}
            ${temReserva
                ? `<p class="radar-reserva-aviso">🔒 Reservado por ${escapeHtml(cliente.reservadoPor)} até ${escapeHtml(cliente.reservadoAte)}${bloqueada ? ` — só ${escapeHtml(cliente.reservadoPor)} pode agir nessa empresa até lá.` : '.'}</p>`
                : ''}
            <div class="form-actions" style="flex-direction:row;gap:0.5rem;margin-top:0.5rem">
                <button type="button" class="primary-button${bloqueada ? ' radar-action-disabled' : ''}" style="width:auto;flex:1;margin-top:0" id="radar-btn-atendido" ${bloqueada ? 'disabled' : ''}>Já é atendido</button>
                <button type="button" class="mini-button-danger${bloqueada ? ' radar-action-disabled' : ''}" style="width:auto;flex:1;margin-top:0;padding:0.7rem;border-radius:var(--radius-sm);background:#fef2f2;color:#b91c1c;border:1.5px solid #fecaca" id="radar-btn-recusou" ${bloqueada ? 'disabled' : ''}>Recusou</button>
            </div>
            <div class="form-actions" style="flex-direction:column;gap:0.5rem;margin-top:0.5rem">
                ${!bloqueada && !temReserva ? `<button type="button" class="secondary-button" id="radar-btn-reservar">🔒 Reservar pra mim</button>` : ''}
                ${!bloqueada && reservaMinha ? `<button type="button" class="secondary-button" id="radar-btn-renovar">🔄 Renovar reserva</button>` : ''}
                <button type="button" class="secondary-button${bloqueada ? ' radar-action-disabled' : ''}" id="radar-btn-agendar" ${bloqueada ? 'disabled' : ''}>Agendar prospecção</button>
            </div>
            ${!bloqueada && (cliente.status === 'ja_atendido' || cliente.status === 'recusado') ? `
            <div class="form-actions" style="margin-top:0.5rem">
                <button type="button" class="mini-button" id="radar-btn-desfazer">↩️ Desfazer (voltar pra "nunca contatado")</button>
            </div>` : ''}
        </div>
    `;
    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector('#radar-btn-fechar').addEventListener('click', close);

    overlay.querySelector('#radar-btn-atendido').addEventListener('click', async () => {
        const btn = overlay.querySelector('#radar-btn-atendido');
        setSaving(true, btn, 'Salvando...');
        const result = await callAPI('updateRadarClienteStatus', { user: state.currentUser, id: cliente.id, status: 'ja_atendido' });
        if (result.status === 'success') {
            cliente.status = 'ja_atendido';
            cliente.statusPor = state.currentUser.name;
            cliente.statusData = formatDateForDisplay(new Date());
            // Mesma regra do backend: quem tinha a reserva ativa leva o
            // crédito de "indicou", não necessariamente quem clicou agora —
            // e a reserva em si é limpa (calculado ANTES de zerar embaixo).
            cliente.indicadoPor = cliente.reservadoPorEmail ? cliente.reservadoPor : state.currentUser.name;
            cliente.indicadoPorEmail = cliente.reservadoPorEmail || state.currentUser.email;
            cliente.reservadoPor = '';
            cliente.reservadoPorEmail = '';
            cliente.reservadoAte = '';
            showToast('Marcado como já atendido.');
            close();
            refresh();
        } else {
            showToast(result.message || 'Não foi possível atualizar.', true);
            setSaving(false, btn);
        }
    });

    overlay.querySelector('#radar-btn-recusou').addEventListener('click', () => {
        close();
        openRecusarModal(cliente, refresh);
    });

    overlay.querySelector('#radar-btn-reservar')?.addEventListener('click', async () => {
        const btn = overlay.querySelector('#radar-btn-reservar');
        setSaving(true, btn, 'Reservando...');
        const result = await callAPI('reservarRadarCliente', { user: state.currentUser, id: cliente.id });
        if (result.status === 'success') {
            cliente.reservadoPor = state.currentUser.name;
            cliente.reservadoPorEmail = state.currentUser.email;
            cliente.reservadoAte = result.reservadoAte;
            showToast('Empresa reservada pra você.');
            close();
            refresh();
        } else {
            showToast(result.message || 'Não foi possível reservar.', true);
            setSaving(false, btn);
        }
    });

    overlay.querySelector('#radar-btn-renovar')?.addEventListener('click', async () => {
        const btn = overlay.querySelector('#radar-btn-renovar');
        setSaving(true, btn, 'Renovando...');
        const result = await callAPI('renovarReservaRadarCliente', { user: state.currentUser, id: cliente.id });
        if (result.status === 'success') {
            cliente.reservadoAte = result.reservadoAte;
            showToast('Reserva renovada.');
            close();
            refresh();
        } else {
            showToast(result.message || 'Não foi possível renovar.', true);
            setSaving(false, btn);
        }
    });

    overlay.querySelector('#radar-btn-editar-indicacao')?.addEventListener('click', () => {
        close();
        openEditarIndicacaoModal(cliente, refresh);
    });

    overlay.querySelector('#radar-btn-agendar').addEventListener('click', () => {
        close();
        // Razão social identifica a empresa de verdade — Nome Fantasia às
        // vezes é só o nome do local (ex.: agências de banco cujo "Nome
        // Fantasia" é literalmente a cidade, tipo "MARILIA (SP)"), o que
        // deixa o campo Cliente da visita parecendo o nome de uma cidade
        // em vez de uma empresa.
        navigateTo('visit-new', {
            prefill: { Cliente: cliente.nome || cliente.nomeFantasia, Cidade: cliente.cidade },
            radarClienteId: cliente.id
        });
    });

    overlay.querySelector('#radar-btn-desfazer')?.addEventListener('click', async () => {
        if (!confirm('Voltar essa empresa pra "nunca contatado"? Isso apaga o status atual e a indicação registrada.')) return;
        const btn = overlay.querySelector('#radar-btn-desfazer');
        setSaving(true, btn, 'Desfazendo...');
        const result = await callAPI('updateRadarClienteStatus', { user: state.currentUser, id: cliente.id, status: 'buscado' });
        if (result.status === 'success') {
            cliente.status = 'buscado';
            cliente.indicadoPor = '';
            cliente.indicadoPorEmail = '';
            showToast('Status desfeito.');
            close();
            refresh();
        } else {
            showToast(result.message || 'Não foi possível desfazer.', true);
            setSaving(false, btn);
        }
    });
}

function openRecusarModal(cliente, refresh) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card" style="text-align:left">
            <h3 style="margin-top:0">Recusou / não quer</h3>
            <p class="helper-text" style="text-align:left">${escapeHtml(cliente.nomeFantasia || cliente.nome || '')}</p>
            <div class="form-group full-width">
                <label for="radar-motivo">Motivo (opcional)</label>
                <textarea id="radar-motivo" rows="3" placeholder="Ex: já tem fornecedor, não teve interesse..."></textarea>
            </div>
            <div class="form-group full-width">
                <label for="radar-retorno">Retornar em (opcional)</label>
                <input type="date" id="radar-retorno">
                <div style="display:flex;gap:0.4rem;margin-top:0.4rem">
                    <button type="button" class="mini-button" data-shortcut="3">+3 meses</button>
                    <button type="button" class="mini-button" data-shortcut="6">+6 meses</button>
                </div>
            </div>
            <div class="form-actions">
                <button type="button" class="secondary-button" id="radar-recusar-cancelar">Cancelar</button>
                <button type="button" class="primary-button" id="radar-recusar-salvar">Salvar</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector('#radar-recusar-cancelar').addEventListener('click', close);
    overlay.querySelectorAll('[data-shortcut]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const months = Number(btn.dataset.shortcut);
            const d = new Date();
            d.setMonth(d.getMonth() + months);
            document.getElementById('radar-retorno').value = d.toISOString().slice(0, 10);
        });
    });

    overlay.querySelector('#radar-recusar-salvar').addEventListener('click', async () => {
        const btn = overlay.querySelector('#radar-recusar-salvar');
        setSaving(true, btn, 'Salvando...');
        const motivo = document.getElementById('radar-motivo').value.trim();
        const retorno = document.getElementById('radar-retorno').value;
        const result = await callAPI('updateRadarClienteStatus', {
            user: state.currentUser, id: cliente.id, status: 'recusado', motivo, retornoPrevisto: retorno || undefined
        });
        if (result.status === 'success') {
            cliente.status = 'recusado';
            cliente.statusPor = state.currentUser.name;
            cliente.statusData = formatDateForDisplay(new Date());
            cliente.statusMotivo = motivo;
            // input type=date vem em ISO (AAAA-MM-DD) — reformata sem passar
            // por Date() pra não arriscar virar 1 dia pra trás por fuso.
            cliente.statusRetornoPrevisto = retorno ? retorno.split('-').reverse().join('/') : '';
            cliente.reservadoPor = '';
            cliente.reservadoPorEmail = '';
            cliente.reservadoAte = '';
            showToast('Marcado como recusado.');
            close();
            refresh();
        } else {
            showToast(result.message || 'Não foi possível atualizar.', true);
            setSaving(false, btn);
        }
    });
}

// Admin-only — corrige quem fica com o crédito de "indicou" um cliente já
// fechado (a captura automática, ver handleUpdateRadarClienteStatus, credita
// quem tinha a reserva ativa na hora; isso aqui é só pra corrigir um engano
// ou registrar manualmente quando não havia reserva nenhuma).
function openEditarIndicacaoModal(cliente, refresh) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card" style="text-align:left">
            <h3 style="margin-top:0">Quem indicou</h3>
            <p class="helper-text" style="text-align:left">${escapeHtml(cliente.nomeFantasia || cliente.nome || '')}</p>
            <div class="form-group full-width">
                <label for="radar-indicacao-select">Vendedor</label>
                <select id="radar-indicacao-select"><option value="">Carregando...</option></select>
            </div>
            <div class="form-actions">
                <button type="button" class="secondary-button" id="radar-indicacao-cancelar">Cancelar</button>
                <button type="button" class="primary-button" id="radar-indicacao-salvar">Salvar</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector('#radar-indicacao-cancelar').addEventListener('click', close);

    const select = overlay.querySelector('#radar-indicacao-select');
    callAPI('getAdminData', { user: state.currentUser }).then((result) => {
        const users = result.status === 'success' ? (result.data.users || []) : [];
        select.innerHTML = `
            <option value="">Sem indicação</option>
            ${users.map((u) => `<option value="${escapeHtml(u.EmailLogin)}" ${u.EmailLogin === cliente.indicadoPorEmail ? 'selected' : ''}>${escapeHtml(u.NomeVendedor)}</option>`).join('')}
        `;
    });

    overlay.querySelector('#radar-indicacao-salvar').addEventListener('click', async () => {
        const btn = overlay.querySelector('#radar-indicacao-salvar');
        setSaving(true, btn, 'Salvando...');
        const option = select.selectedOptions[0];
        const indicadoPorEmail = select.value;
        const indicadoPor = indicadoPorEmail ? (option ? option.textContent : '') : '';
        const result = await callAPI('setRadarClienteIndicacao', {
            user: state.currentUser, id: cliente.id, indicadoPor, indicadoPorEmail
        });
        if (result.status === 'success') {
            cliente.indicadoPor = indicadoPor;
            cliente.indicadoPorEmail = indicadoPorEmail;
            showToast('Indicação atualizada.');
            close();
            refresh();
        } else {
            showToast(result.message || 'Não foi possível salvar.', true);
            setSaving(false, btn);
        }
    });
}

