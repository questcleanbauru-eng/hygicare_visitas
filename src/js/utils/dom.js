import { state, addDocumentClickListener } from '../app.js';
import { escapeHtml, parseDisplayDate, getFieldIcon } from './format.js';

export function showLoginNotification(prevDate) {
    const newVisits = (state.visits || []).filter((v) => {
        const d = parseDisplayDate(v.dataVisita);
        return d && d > prevDate;
    }).length;
    const newProposals = (state.proposals || []).filter((p) => {
        const d = parseDisplayDate(p.data);
        return d && d > prevDate;
    }).length;
    const newFunil = (state.funil || []).filter((f) => {
        const d = parseDisplayDate(f.data);
        return d && d > prevDate;
    }).length;

    if (newVisits + newProposals + newFunil === 0) return;

    const parts = [];
    if (newVisits > 0) parts.push(`${newVisits} nova${newVisits !== 1 ? 's' : ''} visita${newVisits !== 1 ? 's' : ''}`);
    if (newProposals > 0) parts.push(`${newProposals} nova${newProposals !== 1 ? 's' : ''} proposta${newProposals !== 1 ? 's' : ''}`);
    if (newFunil > 0) parts.push(`${newFunil} nova${newFunil !== 1 ? 's' : ''} oportunidade${newFunil !== 1 ? 's' : ''}`);

    document.querySelector('.login-notif-banner')?.remove();

    const banner = document.createElement('div');
    banner.className = 'login-notif-banner';
    banner.innerHTML = `
        <span style="font-size:1.1rem">🔔</span>
        <div style="flex:1;min-width:0">
            <strong>Desde seu último acesso</strong><br>
            <span>${escapeHtml(parts.join(', '))}</span>
        </div>
        <button type="button" class="login-notif-close" onclick="this.closest('.login-notif-banner').remove()">✕</button>
    `;

    const mainContent = document.getElementById('main-content');
    if (mainContent) { mainContent.insertBefore(banner, mainContent.firstChild); }
}


export function debounce(fn, ms) {
    var t;
    return function() {
        var args = arguments;
        clearTimeout(t);
        t = setTimeout(function() { fn.apply(null, args); }, ms);
    };
}


export function renderSimpleOptions(values, selectedValue) {
    const items = Array.isArray(values) ? values : [];
    return ['<option value="">Selecione</option>'].concat(
        items.map((value) => `<option value="${escapeHtml(value)}" ${value === selectedValue ? 'selected' : ''}>${escapeHtml(value)}</option>`)
    ).join('');
}


export function rebuildFilterOptions(selector, values) {
    const sel = document.querySelector(selector);
    if (!sel) return;
    const current = sel.value;
    sel.innerHTML = `<option value="">Todos</option>` +
        (Array.isArray(values) ? values : []).map((v) =>
            `<option value="${escapeHtml(v)}"${v === current ? ' selected' : ''}>${escapeHtml(v)}</option>`
        ).join('');
}

// Fileira de chips de ano — usado depois de "Ver tudo" pra filtrar o
// historico completo por ano em vez de olhar tudo de uma vez.
// Select "Ano" (ver scopeYearFilterFieldsHtml, format.js) — reaproveita o
// mesmo elemento <select> a cada chamada (via .onchange=, não
// addEventListener, pra não empilhar listener duplicado a cada re-render),
// então pode ser chamado de novo sempre que o conjunto de dados carregado
// mudar (ex.: depois de "Tudo" trazer o histórico completo).
export function wireYearSelect(selectId, dates, selectedYear, onSelectYear) {
    const select = document.getElementById(selectId);
    if (!select) return;
    const years = Array.from(new Set(dates.map((d) => d && d.getFullYear()).filter(Boolean))).sort((a, b) => b - a);
    select.innerHTML = `<option value="">Todos</option>${years.map((y) => `<option value="${y}"${selectedYear === y ? ' selected' : ''}>${y}</option>`).join('')}`;
    select.onchange = () => onSelectYear(select.value ? Number(select.value) : null);
}


// Um item da lista pode ser uma string simples (a maioria dos campos:
// cidade, tipo de visita, área de atuação…) ou um objeto rico
// { value, label, search } — usado pelo picker de "Cliente cadastrado" pra
// mostrar o Nome Fantasia na lista mas continuar buscando pelo nome oficial
// também, e selecionar sempre gravando o nome oficial (value).
function normalizeSearchableItem(raw) {
    if (raw && typeof raw === 'object') {
        const value = String(raw.value ?? '').trim();
        const label = String(raw.label ?? raw.value ?? '').trim();
        const search = String(raw.search ?? raw.label ?? raw.value ?? '').trim();
        // alts: outros textos que contam como "bate exato" no blur (ex.: o
        // nome oficial do cliente, quando o valor gravado é o fantasia).
        const alts = Array.isArray(raw.alts) ? raw.alts.map((a) => String(a ?? '').trim()).filter(Boolean) : [];
        return { value, label, search, alts };
    }
    const s = String(raw ?? '').trim();
    return { value: s, label: s, search: s, alts: [] };
}

// pinned / pinnedLabel (opcionais): valores que aparecem primeiro na lista
// (ex.: "Recentes", "Mais usados"). Com o campo vazio, vêm sob um título
// próprio e o resto segue embaixo; digitando, os que batem com a busca vêm
// na frente. Nenhuma opção some — só a ordem muda.
export function initializeSearchableInput({ input, menu, items = [], onSelect = null, multiSelect = false, maxSelections = 1, selectedItems = [], selectedContainer = null, selectionLabel = 'item', onSelectionChange = null, allowFreeText = false, pinned = [], pinnedLabel = '' }) {
    if (!input || !menu) {
        return;
    }

    const seenValues = new Set();
    const normalizedItems = [];
    (Array.isArray(items) ? items : []).forEach((raw) => {
        const item = normalizeSearchableItem(raw);
        if (!item.value || seenValues.has(item.value)) return;
        seenValues.add(item.value);
        normalizedItems.push(item);
    });
    const selectedValues = Array.isArray(selectedItems) ? selectedItems : [];

    // Ignora acento na busca ("sao paulo" acha "São Paulo") e serve também
    // pra checar no blur se o texto digitado bate com alguma opção real.
    const stripAccents = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
    const matchKey = (s) => stripAccents(s).trim().toLowerCase();
    // Bate tanto pelo valor gravado (ex.: nome oficial) quanto pelo rótulo
    // mostrado na lista (ex.: nome fantasia) — quem digitou um dos dois por
    // completo não pode ser tratado como "não encontrado".
    const exactMatch = (value) => {
        const k = matchKey(value);
        return normalizedItems.find((item) => matchKey(item.value) === k || matchKey(item.label) === k || item.alts.some((a) => matchKey(a) === k));
    };

    const renderSelectedItems = () => {
        if (!selectedContainer) {
            return;
        }

        if (selectedValues.length === 0) {
            selectedContainer.innerHTML = '';
            return;
        }

        selectedContainer.innerHTML = selectedValues.map((item) => `
            <button type="button" class="selected-type-chip" data-remove-value="${escapeHtml(item)}">
                <span>${escapeHtml(item)}</span>
                <span aria-hidden="true">x</span>
            </button>
        `).join('');

        selectedContainer.querySelectorAll('[data-remove-value]').forEach((button) => {
            button.addEventListener('click', () => {
                const valueToRemove = button.dataset.removeValue || '';
                const index = selectedValues.indexOf(valueToRemove);
                if (index >= 0) {
                    selectedValues.splice(index, 1);
                }
                renderSelectedItems();
                if (onSelectionChange) {
                    onSelectionChange(selectedValues.slice());
                }
                input.focus();
            });
        });
    };

    const closeMenu = () => {
        menu.innerHTML = '';
        menu.classList.remove('visible');
    };

    const openMenu = (query = '') => {
        const normalizedQuery = matchKey(query);
        let filteredItems = normalizedQuery
            ? normalizedItems.filter((item) => matchKey(item.search).includes(normalizedQuery))
            : normalizedItems;

        if (filteredItems.length === 0) {
            closeMenu();
            return;
        }

        const pinnedSet = new Set((Array.isArray(pinned) ? pinned : []).map((p) => String(p)));
        const pinnedItems = pinnedSet.size
            ? Array.from(pinnedSet).map((p) => filteredItems.find((item) => item.value === p)).filter(Boolean)
            : [];
        if (pinnedItems.length) {
            filteredItems = pinnedItems.concat(filteredItems.filter((item) => !pinnedSet.has(item.value)));
        }

        // data-value é o que de fato é gravado (ex.: nome oficial do
        // cliente); o texto do botão é o rótulo mostrado (ex.: nome
        // fantasia) — podem ser diferentes.
        const optionHtml = (item) => `
            <button type="button" class="searchable-select-option${pinnedSet.has(item.value) ? ' is-pinned' : ''}" data-value="${escapeHtml(item.value)}">${escapeHtml(item.label)}</button>
        `;
        const showGroups = pinnedItems.length > 0 && !normalizedQuery && pinnedLabel;
        menu.innerHTML = showGroups
            ? `<div class="searchable-select-group" aria-hidden="true">${escapeHtml(pinnedLabel)}</div>`
                + pinnedItems.map(optionHtml).join('')
                + (filteredItems.length > pinnedItems.length ? '<div class="searchable-select-group" aria-hidden="true">Todos</div>' : '')
                + filteredItems.slice(pinnedItems.length, 150).map(optionHtml).join('')
            : filteredItems.slice(0, 150).map(optionHtml).join('');
        menu.classList.add('visible');

        menu.querySelectorAll('[data-value]').forEach((button) => {
            button.addEventListener('click', () => {
                const selectedValue = button.dataset.value || '';
                if (multiSelect) {
                    if (selectedValues.includes(selectedValue)) {
                        closeMenu();
                        input.value = '';
                        return;
                    }
                    if (selectedValues.length >= maxSelections) {
                        showToast(`Voce pode selecionar ate ${maxSelections} ${selectionLabel === 'tipo' ? 'tipos' : 'itens'}.`, true);
                        closeMenu();
                        return;
                    }
                    selectedValues.push(selectedValue);
                    input.value = '';
                    renderSelectedItems();
                    if (onSelectionChange) {
                        onSelectionChange(selectedValues.slice());
                    }
                } else {
                    input.value = selectedValue;
                    if (onSelect) {
                        onSelect(input.value);
                    }
                    if (onSelectionChange) {
                        onSelectionChange([selectedValue]);
                    }
                }
                closeMenu();
                input.dispatchEvent(new Event('change', { bubbles: true }));
            });
        });
    };

    // Só valida no blur se o usuário de fato digitou algo — assim um valor
    // pré-preenchido (edição) que o usuário só tabulou sem tocar nunca é
    // apagado, mesmo que não bata 100% com a lista atual de opções.
    let dirty = false;
    input.addEventListener('focus', () => {
        // Campo somente leitura (ex.: cidade/área que vieram do cadastro do
        // cliente) não abre lista nenhuma.
        if (input.readOnly || input.disabled) return;
        // Valor já bate exato com uma opção (ex.: campo "Vendedor" do admin,
        // pré-preenchido com o próprio nome) — abre com a lista inteira em
        // vez de filtrar só por esse valor, senão só apareceria a própria
        // opção, escondendo todo mundo que dava pra escolher no lugar. Some
        // o texto selecionado também, pra digitar já substituir.
        const showAll = !!exactMatch(input.value);
        if (showAll) input.select();
        openMenu(showAll ? '' : input.value);
    });
    input.addEventListener('input', () => { if (input.readOnly || input.disabled) return; dirty = true; openMenu(input.value); });
    input.addEventListener('blur', () => {
        // Atraso pra deixar o click numa opção do menu (que também dispara
        // blur) rodar primeiro e já preencher input.value com um valor válido.
        setTimeout(() => {
            closeMenu();
            if (!dirty) return;
            const typed = input.value.trim();
            if (!typed) return;
            if (multiSelect) {
                // Sobra de texto que não virou chip — limpa sem aviso, já
                // que a seleção real fica em selectedValues, não no input.
                if (!exactMatch(typed)) { input.value = ''; }
                return;
            }
            // allowFreeText: pra campos onde a lista é só uma sugestão (ex.:
            // cliente cadastrado), não um valor fechado (ex.: filtro) — texto
            // que não bate com nada é aceito como está, sem limpar/avisar.
            if (!allowFreeText && !exactMatch(typed)) {
                input.value = '';
                showToast(`Nenhuma opção encontrada para "${typed}".`, true);
                input.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }, 120);
    });

    addDocumentClickListener((event) => {
        if (!menu.contains(event.target) && event.target !== input) {
            closeMenu();
        }
    });

    renderSelectedItems();
}


// Filtro de múltipla escolha (Status, Cidade, Vendedor, Tipo…): um botão
// mostra um resumo ("Todos" / "IDENTIFICAR" / "3 selecionados") e abre um
// menu com checkbox por opção. O valor de verdade fica num
// <input type="hidden"> como string separada por vírgula — lido/escrito
// com `.value` igual a qualquer outro campo, então "Salvar filtro atual",
// "Limpar" e o "lembrar filtro entre navegações" de cada tela continuam
// funcionando sem precisar saber que esse campo é diferente dos outros.
// `options` pode mudar depois (ex.: "Ver tudo" carregando mais status) —
// chamar de novo com a lista atualizada não reanexa os listeners de clique
// (senão um toque no botão abriria e fechunderia o menu ao mesmo tempo).
// emptyLabel: texto do botão quando nada está marcado — 'Todos' faz sentido
// pra filtro ("sem filtro = mostra todos"), mas fica enganoso num campo tipo
// "quem notificar" (nada marcado não deveria parecer "notificar todos").
// exclusiveValue: valor de uma opção tipo "Nenhum"/"Não notificar" que, ao
// ser marcada, desmarca todas as outras (e vice-versa) — as duas coisas não
// fazem sentido juntas.
export function wireMultiCheckFilter({ triggerId, inputId, menuId, options, emptyLabel = 'Todos', exclusiveValue }) {
    const trigger = document.getElementById(triggerId);
    const input = document.getElementById(inputId);
    const menu = document.getElementById(menuId);
    if (!trigger || !input || !menu) return;

    trigger._multiCheckOptions = options;
    const sync = () => {
        const sel = (input.value || '').split(',').filter(Boolean);
        trigger.textContent = sel.length === 0 ? emptyLabel : sel.length === 1 ? sel[0] : `${sel.length} selecionados`;
        trigger.classList.toggle('has-value', sel.length > 0);
    };
    sync();
    if (trigger.dataset.multiCheckWired) return;
    trigger.dataset.multiCheckWired = '1';

    const renderMenu = () => {
        const sel = new Set((input.value || '').split(',').filter(Boolean));
        const opts = trigger._multiCheckOptions || [];
        menu.innerHTML = opts.map((o) => `
            <label class="searchable-select-option multi-check-option">
                <input type="checkbox" value="${escapeHtml(o)}" ${sel.has(o) ? 'checked' : ''}>
                <span>${escapeHtml(o)}</span>
            </label>
        `).join('');
        menu.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
            cb.addEventListener('change', () => {
                const cur = new Set((input.value || '').split(',').filter(Boolean));
                if (cb.checked) {
                    if (exclusiveValue) cur.clear();
                    cur.add(cb.value);
                } else {
                    cur.delete(cb.value);
                }
                input.value = Array.from(cur).join(',');
                sync();
                input.dispatchEvent(new Event('change', { bubbles: true }));
                if (exclusiveValue) renderMenu();
            });
        });
    };
    trigger.addEventListener('click', () => {
        const opening = !menu.classList.contains('visible');
        if (opening) {
            renderMenu();
            // Abre pra cima quando não cabe embaixo — ex.: "Notificar outros
            // usuários" é o último campo antes do botão Salvar em alguns
            // formulários (Funil/Proposta/Visita), e o menu (fixo embaixo do
            // campo) acabava sobrepondo o botão. 230px cobre o max-height
            // (210px) do menu + a margem de 0.4rem acima dele.
            const rect = trigger.getBoundingClientRect();
            menu.classList.toggle('opens-up', (window.innerHeight - rect.bottom) < 230);
        }
        menu.classList.toggle('visible', opening);
    });
    addDocumentClickListener((event) => {
        if (!menu.contains(event.target) && event.target !== trigger) menu.classList.remove('visible');
    });
}

// Sincroniza só o rótulo do botão (ex.: depois de "Limpar"/aplicar um
// filtro salvo, que mexe direto no <input type="hidden"> sem passar pelo
// wireMultiCheckFilter) — sem isso o botão continuaria mostrando a seleção
// antiga até o usuário abrir o menu de novo.
export function syncMultiCheckFilterLabel(triggerId, inputId, emptyLabel = 'Todos') {
    const trigger = document.getElementById(triggerId);
    const input = document.getElementById(inputId);
    if (!trigger || !input) return;
    const sel = (input.value || '').split(',').filter(Boolean);
    trigger.textContent = sel.length === 0 ? emptyLabel : sel.length === 1 ? sel[0] : `${sel.length} selecionados`;
    trigger.classList.toggle('has-value', sel.length > 0);
}


// Ícones de ação (grupo do cabeçalho de detalhe: Cliente 360°, Apagar, "Ao
// Funil"...). SVG stroke em currentColor, não emoji — os emojis renderizavam
// multicoloridos, com baseline/tamanho variáveis e sem herdar a cor do botão
// (azul/verde/vermelho da variante). 16px pra bater com o ícone do WhatsApp
// que já era SVG; mesmo viewBox/stroke-width do conjunto do menu (ui.js).
const ACTION_ICON_PATHS = {
    user:   '<circle cx="12" cy="8" r="4"/><path d="M4 20c0-4.4 3.6-7 8-7s8 2.6 8 7"/>',
    trash:  '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/>',
    funnel: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
    check:  '<circle cx="12" cy="12" r="10"/><polyline points="8 12.5 11 15.5 16 9"/>',
    alert:  '<path d="M12 3 21 19H3z"/><line x1="12" y1="9" x2="12" y2="14"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    pin:    '<path d="M12 22s7-6.1 7-12a7 7 0 0 0-14 0c0 5.9 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/>',
    file:   '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>',
    edit:   '<path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/>',
    copy:   '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'
};

export function actionIcon(name, size = 16) {
    const p = ACTION_ICON_PATHS[name];
    if (!p) { return ''; }
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
}


export function renderDetailRow(label, value) {
    const icon = getFieldIcon(label);
    // Texto curto (data, nome, "-") fica lado a lado com o rótulo, alinhado
    // à direita — bom pra escanear uma lista de campo:valor. Um texto longo
    // (observação, comentário) nesse mesmo layout fica com a "bandeira" do
    // parágrafo do lado errado (alinhado à direita) e espremido na metade
    // da largura da tela — em vez disso empilha o rótulo em cima e usa a
    // largura inteira, alinhado à esquerda como texto normal.
    // Também empilha quando o rótulo é longo ("Potencial do Cliente",
    // "Enviar Aviso de vencimento") e o valor não é trivialmente curto: nesse
    // caso, lado a lado numa tela de 375-430px, o valor ficava sem espaço.
    // (Abaixo de 400px o CSS já empilha tudo — isso cobre a faixa acima.)
    const v = String(value || '');
    const isLong = v.length > 24 || (String(label).length > 14 && v.length > 12);
    return `
        <div class="detail-row${isLong ? ' detail-row-block' : ''}">
            <span class="detail-label">${icon ? `<span class="detail-label-icon" aria-hidden="true">${icon}</span>` : ''}${escapeHtml(label)}</span>
            <strong class="detail-value">${escapeHtml(value || '-')}</strong>
        </div>
    `;
}


// Só http(s) — bloqueia javascript:/data:/outros esquemas que um link salvo
// (ex.: anexo de contrato, texto livre) pudesse carregar e executar ao clicar.
export function openExternal(url) {
    // Sem base: exige URL absoluta — um link de anexo nunca deveria ser um
    // caminho relativo, e isso também rejeita string vazia/lixo de cara.
    let parsed;
    try { parsed = new URL(String(url || '')); } catch (e) { parsed = null; }
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
        showToast('Link inválido.', true);
        return;
    }
    const a = document.createElement('a');
    a.href = parsed.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
}

// No celular, abrir wa.me já cai direto no app do WhatsApp com a mensagem
// pronta — a melhor experiência possível. No computador, a mesma wa.me abre
// uma aba nova do WhatsApp Web pedindo pra escanear QR (quem já tem o
// WhatsApp Web/Desktop aberto não precisa disso) — pedido do Bruno: só
// copia o texto, pra colar direto na conversa já aberta.
export function shareWhatsApp(text) {
    if (isMobileOS()) {
        openExternal(`https://wa.me/?text=${encodeURIComponent(text)}`);
        return;
    }
    navigator.clipboard.writeText(text)
        .then(() => showToast('Mensagem copiada! Cole no WhatsApp.'))
        .catch(() => showToast('Não foi possível copiar.', true));
}


export function showSuccessPopup(message) {
    let overlay = document.getElementById('success-popup-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'success-popup-overlay';
        document.body.appendChild(overlay);
    }
    overlay.innerHTML = `
        <div class="success-popup">
            <div class="success-popup-icon">✓</div>
            <p class="success-popup-msg">${escapeHtml(message)}</p>
            <button type="button" class="success-popup-close">OK</button>
        </div>`;
    overlay.classList.add('visible');
    const close = () => overlay.classList.remove('visible');
    overlay.querySelector('.success-popup-close').addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) { close(); } });
    setTimeout(close, 4000);
}


export function showRefreshIndicator() {
    let el = document.getElementById('refresh-indicator');
    if (!el) {
        el = document.createElement('div');
        el.id = 'refresh-indicator';
        el.className = 'refresh-indicator';
        const app = document.getElementById('app');
        const main = document.getElementById('main-content');
        if (app && main) { app.insertBefore(el, main); }
    }
    el.classList.add('visible');
}


export function hideRefreshIndicator() {
    const el = document.getElementById('refresh-indicator');
    if (el) { el.classList.remove('visible'); }
}


// Aviso de envios guardados no aparelho esperando internet. Amarelo com
// a contagem enquanto houver pendência; quando a fila zera depois de ter
// tido algo, vira verde "✓ Tudo enviado" por alguns segundos e some.
let _pendentesAntes = 0;
let _pendentesTimer = null;
export function updatePendingSyncBanner(count) {
    let el = document.getElementById('pending-sync-banner');
    const n = count > 0 ? count : 0;
    if (!el && n === 0) { _pendentesAntes = 0; return; }
    if (!el) {
        el = document.createElement('div');
        el.id = 'pending-sync-banner';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        document.body.appendChild(el);
    }
    clearTimeout(_pendentesTimer);
    if (n > 0) {
        el.innerHTML = `<span class="pending-sync-spinner"></span> ${n} envio${n !== 1 ? 's' : ''} aguardando internet`;
        el.classList.remove('is-ok');
        el.classList.add('visible');
    } else if (_pendentesAntes > 0) {
        el.innerHTML = '✓ Tudo enviado';
        el.classList.add('visible', 'is-ok');
        _pendentesTimer = setTimeout(() => el.classList.remove('visible', 'is-ok'), 2600);
    } else {
        el.classList.remove('visible', 'is-ok');
    }
    _pendentesAntes = n;
}


// Enter num campo de texto normalmente submete o form — perigoso em
// formulários longos (Nova/Editar Visita, Proposta, Funil) com campo de
// busca (Tipo da Visita, Cidade…): apertar Enter pra tentar selecionar uma
// opção da lista submetia o form no meio do caminho, salvando o que
// estivesse digitado até ali (ex.: "op" em vez de "OPORTUNIDADE"). Só o
// botão de salvar deve submeter; Enter numa textarea continua normal
// (quebra de linha).
export function preventEnterSubmit(form) {
    if (!form) return;
    form.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.target.tagName === 'TEXTAREA') return;
        e.preventDefault();
    });
}


// Trava um botão de salvar/excluir enquanto uma chamada assíncrona está em
// voo, restaurando o texto original ao final (sucesso ou erro).
export function setSaving(active, btn, loadingText = 'Salvando...') {
    if (!btn) return;
    if (active) {
        btn.dataset.originalText = btn.textContent;
        btn.disabled = true;
        btn.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span>${escapeHtml(loadingText)}`;
        btn.classList.add('is-salvando');
    } else {
        btn.disabled = false;
        btn.classList.remove('is-salvando');
        btn.textContent = btn.dataset.originalText || 'Salvar';
    }
}


// Aviso rápido no rodapé. undoFn (opcional) mostra um botão — por padrão
// "Desfazer"; opts.acao troca o rótulo (ex.: "Registrar visita") e
// opts.sub põe uma segunda linha menor (ex.: o nome do cliente). Com botão,
// o aviso fica um pouco mais na tela e mostra uma barrinha do tempo.
export function showToast(message, isError = false, undoFn = null, opts = {}) {
    let toast = document.getElementById('app-toast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'app-toast';
        toast.className = 'toast';
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');
        document.body.appendChild(toast);
    }
    const duracao = opts.duracao || (undoFn ? 6000 : 4500);
    const sub = opts.sub ? `<span class="toast-sub">${escapeHtml(opts.sub)}</span>` : '';
    toast.innerHTML = `<span class="toast-ico" aria-hidden="true">${isError ? '!' : '✓'}</span>`
        + `<span class="toast-tx"><span class="toast-msg">${escapeHtml(message)}</span>${sub}</span>`
        + (undoFn ? `<button class="toast-undo-btn" type="button">${escapeHtml(opts.acao || 'Desfazer')}</button><span class="toast-bar" style="animation-duration:${duracao}ms"></span>` : '');
    if (undoFn) {
        toast.querySelector('.toast-undo-btn').addEventListener('click', () => {
            clearTimeout(state.toastTimer);
            toast.classList.remove('visible');
            undoFn();
        });
    }
    toast.className = `toast ${isError ? 'toast-error' : 'toast-success'}${undoFn ? ' has-acao' : ''}`;
    // força o reinício da animação da barrinha / entrada
    void toast.offsetWidth;
    toast.classList.add('visible');
    if (state.toastTimer) { clearTimeout(state.toastTimer); }
    state.toastTimer = setTimeout(() => { toast.classList.remove('visible'); }, duracao);
}


export function addScrollTop() {
    document.getElementById('page-scroll-top')?.remove();

    const scrollBtn = document.createElement('button');
    scrollBtn.id = 'page-scroll-top';
    scrollBtn.className = 'scroll-top-btn';
    scrollBtn.setAttribute('type', 'button');
    scrollBtn.setAttribute('aria-label', 'Voltar ao topo');
    scrollBtn.textContent = '↑';
    scrollBtn.addEventListener('click', () => {
        document.getElementById('main-content').scrollTo({ top: 0, behavior: 'smooth' });
    });
    document.getElementById('app').appendChild(scrollBtn);

    const main = document.getElementById('main-content');
    const onScroll = () => {
        scrollBtn.classList.toggle('visible', main.scrollTop > 200);
    };
    main.addEventListener('scroll', onScroll, { passive: true });
}

// ── Session expiry ──────────────────────────────────────────────

// "Salvar na agenda" — 6ª tentativa.
// blob:/data: (tentativas 1-3) travavam numa aba em branco "carregando"
// pra sempre — provavelmente bloqueio do próprio WebKit pra navegação de
// topo com esses esquemas, não o app instalado em si.
// Web Share com arquivo (tentativa 4) funcionava mas o iOS só oferece
// "Adicionar à Agenda" numa navegação de verdade pro recurso, nunca
// dentro da folha de compartilhar.
// webcal: (tentativa 5) provou que dá pra navegar a própria aba e
// escapar do app pro Calendário de verdade — mas webcal: sempre abre
// como "Assinatura" (uma agenda pra sincronizar), não como "adicionar 1
// evento", e isso não tem como ajustar (é o significado do esquema).
// Essa é a única combinação ainda não testada isoladamente: https: de
// verdade, navegando a própria aba (sem nova aba) — o jeito padrão que
// qualquer link de calendário na web usa, e que webcal: acabou de provar
// que consegue escapar do app instalado do mesmo jeito.
const isMobileOS = () => /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

export function openIcsEvent({ title, description, dateStr }) {
    const params = new URLSearchParams({
        title: title || '',
        description: description || '',
        date: String(dateStr || '').replace(/-/g, '')
    });
    const url = '/api/ics?' + params.toString();
    if (isMobileOS()) {
        window.location.href = url;
        return;
    }
    window.open(url, '_blank', 'noopener');
}


// ── Field validation helpers ─────────────────────────────────────

export function showFieldError(el, msg) {
    const group = el.closest('.form-group');
    if (!group) return;
    group.classList.add('has-error');
    group.classList.remove('is-valid');
    let errEl = group.querySelector('.field-error-msg');
    if (!errEl) {
        errEl = document.createElement('span');
        errEl.className = 'field-error-msg';
        group.appendChild(errEl);
    }
    errEl.textContent = msg;
}


export function clearFieldError(el) {
    const group = el.closest('.form-group');
    if (!group) return;
    group.classList.remove('has-error');
}

// ── Breadcrumb ───────────────────────────────────────────────────

export function skeletonLine(width = '60%', height = '0.85rem') {
    return `<div class="skel-line" style="width:${width};height:${height}"></div>`;
}


export function skeletonCard(lines = [['70%'], ['45%', '0.7rem']]) {
    return `<div class="skel-card">${lines.map(([w, h]) => skeletonLine(w, h || '0.82rem')).join('')}</div>`;
}


// Carregando padrão do app inteiro (pedido do Bruno): ícone da tela +
// os 12 pontinhos girando + uma frase curta. Os antigos "esqueletos"
// (blocos cinza piscando) agora mostram isso — os nomes das funções
// ficaram iguais pra não mexer em quem chama.
const LOADING_TELA = {
    dashboard: ['🏠', 'Carregando o início...'],
    visits: ['📋', 'Carregando visitas...'], 'visit-detail': ['📋', 'Carregando a visita...'],
    calendar: ['📅', 'Carregando a agenda...'],
    proposals: ['📄', 'Carregando propostas...'], 'proposal-detail': ['📄', 'Carregando a proposta...'],
    funil: ['🎯', 'Carregando o funil...'], 'funil-detail': ['🎯', 'Carregando a oportunidade...'],
    contratos: ['📑', 'Carregando contratos...'], 'contrato-detail': ['📑', 'Carregando o contrato...'],
    manutencao: ['🛠️', 'Carregando manutenções...'], 'manutencao-detail': ['🛠️', 'Carregando o relatório...'],
    'relatorio-tecnico': ['🧰', 'Carregando relatórios técnicos...'], 'relatorio-tecnico-detail': ['🧰', 'Carregando o relatório...'], 'relatorio-tecnico-edit': ['🧰', 'Carregando o relatório...'],
    notificacoes: ['🔔', 'Carregando notificações...'],
    campanhas: ['📢', 'Carregando campanhas...'], 'campanha-preencher': ['📢', 'Carregando a campanha...'],
    lembretes: ['⏰', 'Carregando lembretes...'],
    report: ['📊', 'Carregando o relatório...'],
    radar: ['📡', 'Carregando o radar...'],
    comodatos: ['🔧', 'Carregando comodatos...'],
    admin: ['⚙️', 'Carregando o admin...'],
    'cliente-360': ['👤', 'Carregando o cliente...']
};
function loadingDaTela(padrao = 'Carregando...') {
    const [icone, msg] = LOADING_TELA[state.currentPage] || ['⏳', padrao];
    return loadingState(icone, msg);
}

export function skeletonDashboard() {
    return loadingDaTela('Carregando o início...');
}


export function skeletonList() {
    return loadingDaTela();
}


// Versão pequena, pra dentro de um cartão/seção/modal.
export function inlineLoading(message = 'Carregando...') {
    return `<div class="inline-loading" role="status"><span class="dots-spinner"></span><span>${message}</span></div>`;
}


export function loadingState(icon, message) {
    return `
        <div class="contextual-loading">
            <div class="contextual-loading-icon">${icon}</div>
            <div class="contextual-loading-spinner"></div>
            <p class="contextual-loading-msg">${message}</p>
        </div>
    `;
}


export function skeletonDetail() {
    return loadingDaTela('Carregando detalhes...');
}


// Lista vazia "útil": diz o que foi buscado e oferece o próximo passo.
// botoes: [{ id, label, primario }] — quem chama liga os cliques.
export function emptyStateHtml({ icone = '🔍', titulo, texto = '', botoes = [] }) {
    return `<div class="empty-state empty-state-acao">
        <span class="empty-state-icon" aria-hidden="true">${icone}</span>
        <h3 class="empty-state-titulo">${escapeHtml(titulo)}</h3>
        ${texto ? `<p>${escapeHtml(texto)}</p>` : ''}
        ${botoes.length ? `<div class="empty-state-botoes">${botoes.map((b) => `<button type="button" class="${b.primario ? 'primary-button' : 'secondary-button'}" id="${b.id}">${escapeHtml(b.label)}</button>`).join('')}</div>` : ''}
    </div>`;
}
