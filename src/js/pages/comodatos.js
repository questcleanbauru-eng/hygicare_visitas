import { state, navigateTo, navegacaoAtiva } from '../app.js';
import { callAPI, attemptOrQueue, ensureFormData } from '../api.js';
import { escapeHtml, clienteSearchItem, findClienteByNome, isAdminOrGerenteUser, fieldIconSvg } from '../utils/format.js';
import { showToast, setSaving, loadingState, initializeSearchableInput, actionIcon } from '../utils/dom.js';
import { ensureStyles, NAV_ICON_SVG, COMODATOS_TELA_ATIVA } from '../utils/ui.js';
import { TILE_CORES } from './dashboard.js';

// Comodato de Equipamento — ver lib/handlers/comodatos.js pro desenho
// completo. Três telas nesse arquivo:
//   renderComodatoPreencherPage  — o Kadu registra a semana (link que o
//                                  admin manda, via lembrete de sistema)
//   renderComodatosAdminPage     — o admin acompanha, marca retirada e
//                                  gera o contrato/recibo
//   renderComodatoConferenciaPage — o Kadu confirma, periodicamente, o que
//                                  ainda está ativo

function hojeInput() {
    return new Date().toISOString().slice(0, 10);
}

function novoBloco() {
    return {
        cliente: '', cidade: '', areaAtuacao: '', dataInstalacao: hojeInput(), observacao: '', observacaoAberta: false, equipamentos: [],
        // Documento (recibo / NF-e / contrato) e o que foi lido dele
        arquivo: null, lendo: false, leitura: null, erroLeitura: '',
        clienteDaBase: false, pendencia: '', lidos: new Set()
    };
}

// Grafia errada antiga ("Dluidor Tron") — corrigida só na tela; o valor
// salvo continua o mesmo, então registros antigos não quebram.
export function nomeEquipamentoExibicao(nome) {
    return String(nome || '').replace(/\bdluidor\b/gi, (m) => (m[0] === 'D' ? 'Diluidor' : 'diluidor'));
}

const normTxt = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// PDF vai como está; foto é reduzida (até 1800px, JPEG) — fica leve pra
// subir pelo celular e continua legível pra leitura automática.
const LIMITE_PDF = 3.2 * 1024 * 1024;
async function prepararArquivo(file) {
    const buf = await file.arrayBuffer();
    let hash = '';
    try {
        const dig = await crypto.subtle.digest('SHA-256', buf);
        hash = Array.from(new Uint8Array(dig)).map((x) => x.toString(16).padStart(2, '0')).join('');
    } catch (e) { hash = `${file.name}:${file.size}`; }
    if (/^image\//i.test(file.type)) {
        const url = URL.createObjectURL(file);
        try {
            const img = await new Promise((ok, err) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => err(new Error('Não foi possível abrir essa foto.')); i.src = url; });
            const esc = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight));
            const c = document.createElement('canvas');
            c.width = Math.round(img.naturalWidth * esc); c.height = Math.round(img.naturalHeight * esc);
            c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
            const dataUrl = c.toDataURL('image/jpeg', 0.82);
            const nome = /\.(jpe?g)$/i.test(file.name) ? file.name : file.name.replace(/\.[^.]+$/, '') + '.jpg';
            return { nome, tipo: 'image/jpeg', dataUrl, hash, tamanho: file.size };
        } finally { URL.revokeObjectURL(url); }
    }
    if (file.type !== 'application/pdf') throw new Error('Envie PDF ou foto (JPG/PNG).');
    if (file.size > LIMITE_PDF) throw new Error('PDF grande demais (máx. 3 MB). Tire uma foto do documento.');
    const dataUrl = await new Promise((ok, err) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => err(new Error('Não foi possível ler o arquivo.')); r.readAsDataURL(file); });
    return { nome: file.name, tipo: file.type, dataUrl, hash, tamanho: file.size };
}

// ── Tela do Kadu: registrar a semana ────────────────────────────────────
export async function renderComodatoPreencherPage() {
    const _navOk = navegacaoAtiva();
    ensureStyles('comodatos');
    const mainContent = document.getElementById('main-content');
    mainContent.innerHTML = loadingState('🔧', 'Carregando o formulário...');

    const [fdResult, catalogoResult] = await Promise.all([
        ensureFormData().catch(() => null),
        callAPI('getComodatoCatalogo', { user: state.currentUser }).catch(() => null)
    ]);
    if (!_navOk()) return;
    if (!fdResult || fdResult.status !== 'success') {
        mainContent.innerHTML = '<p class="error-message">Não foi possível carregar os dados do formulário.</p>';
        return;
    }
    const fd = fdResult.data;
    const clientes = fd.clientes || [];
    const equipamentosLookup = fd.equipamentos || [];
    const catalogo = (catalogoResult && catalogoResult.status === 'success') ? catalogoResult.itens : [];
    // "Cardápio" visual: todo item do catálogo (com foto/descrição) +
    // qualquer nome da lista simples de Equipamentos (Admin > Listas) que
    // ainda não ganhou foto.
    const nomesCatalogo = new Set(catalogo.map((it) => it.nome));
    const itensCardapio = [
        ...catalogo,
        ...equipamentosLookup.filter((n) => !nomesCatalogo.has(n)).map((n) => ({ id: '', nome: n, descricao: '', fotoUrl: '' }))
    ];

    const blocos = [novoBloco()];

    function render() {
        mainContent.innerHTML = `
            <div class="page-header">
                <div class="page-header-title-group">
                    <span class="page-header-icon" style="background:${TILE_CORES.comodatos}" aria-hidden="true">${NAV_ICON_SVG.comodatos}</span>
                    <div>
                        <h2>Comodato de Equipamento</h2>
                        <p class="page-subtitle">Anexe o recibo, a NF-e ou o contrato — o app preenche o resto pra você conferir.</p>
                    </div>
                </div>
            </div>
            <div id="comodato-blocos">
                ${blocos.map((b, idx) => blocoHtml(b, idx)).join('')}
            </div>
            <button type="button" class="secondary-button" id="comodato-add-cliente" style="width:100%;margin:0.75rem 0;border-style:dashed">+ Adicionar outro cliente</button>
            <div class="form-actions">
                <button type="button" class="primary-button" id="comodato-enviar" style="width:100%">Conferir e enviar</button>
            </div>
        `;
        blocos.forEach((b, idx) => wireBloco(b, idx));
        document.getElementById('comodato-add-cliente').addEventListener('click', () => { blocos.push(novoBloco()); render(); });
        document.getElementById('comodato-enviar').addEventListener('click', (e) => conferir(e.currentTarget));
    }

    function avisoClienteHtml(b) {
        const l = b.leitura;
        if (!l) return '';
        const c = l.cliente;
        if (c.status === 'encontrado' && b.clienteDaBase) {
            return `<p class="cmd-lido cmd-ok">✓ Cliente encontrado no documento${c.por === 'cnpj' ? ' pelo CNPJ' : ' pelo nome'}. Confira.</p>`;
        }
        if (c.status === 'ambiguo') {
            return `
                <div class="cmd-aviso">
                    <p><b>Achei mais de um cliente parecido.</b> Qual é o certo?</p>
                    <div class="cmd-candidatos">${c.candidatos.map((x, i) => `<button type="button" class="mini-button${normTxt(b.cliente) === normTxt(x.nome) || normTxt(b.cliente) === normTxt(x.nomeFantasia) ? ' is-on' : ''}" data-cand="${i}">${escapeHtml(x.nomeFantasia || x.nome)}${x.cidade ? ` · ${escapeHtml(x.cidade)}` : ''}</button>`).join('')}</div>
                    <p class="cmd-aviso-sub">Vai como <b>aguardando conferência</b> pro admin confirmar.</p>
                </div>`;
        }
        if (c.status === 'nao_encontrado') {
            return `
                <div class="cmd-aviso">
                    <p><b>Não achei o cliente na base.</b>${c.nomeLido ? ` No documento está: “${escapeHtml(c.nomeLido)}”.` : ''} Pesquise e escolha o cliente certo.</p>
                    <p class="cmd-aviso-sub">Vai como <b>aguardando conferência</b> pro admin confirmar.</p>
                </div>`;
        }
        return '';
    }

    function documentoHtml(b, idx) {
        if (b.lendo) {
            return `<div class="cmd-doc is-lendo"><span class="dots-spinner"></span><div><b>${escapeHtml(b.arquivo?.nome || 'Documento')}</b><span>Lendo o documento… isso leva alguns segundos.</span></div></div>`;
        }
        if (b.arquivo) {
            const l = b.leitura;
            const resumo = l ? [l.tipo, l.cliente.status === 'encontrado' ? 'cliente encontrado' : l.cliente.status === 'ambiguo' ? 'cliente a escolher' : 'cliente não encontrado', `${l.equipamentos.length} equipamento${l.equipamentos.length === 1 ? '' : 's'}`, l.data ? 'data lida' : ''].filter(Boolean).join(' · ') : '';
            return `
                <div class="cmd-doc">
                    <span class="cmd-doc-ico" aria-hidden="true">${b.arquivo.tipo === 'application/pdf' ? '📄' : '🖼️'}</span>
                    <div class="cmd-doc-txt">
                        <b>${escapeHtml(b.arquivo.nome)}</b>
                        <span>${b.erroLeitura ? `⚠️ ${escapeHtml(b.erroLeitura)} Preencha abaixo.` : escapeHtml(resumo || 'Anexado')}</span>
                    </div>
                    <button type="button" class="text-link cmd-doc-trocar" data-idx="${idx}">Trocar</button>
                </div>`;
        }
        return `
            <label class="cmd-doc cmd-doc-vazio" for="com-doc-${idx}">
                <span class="cmd-doc-ico" aria-hidden="true">📎</span>
                <div class="cmd-doc-txt"><b>Anexar recibo, NF-e ou contrato</b><span>PDF ou foto — o app lê e preenche cliente, equipamento e data.</span></div>
            </label>`;
    }

    function blocoHtml(b, idx) {
        const l = b.leitura;
        const lidosNaoCasados = l && l.naoCasadas && l.naoCasadas.length;
        return `
        <div class="card comodato-cliente-card" data-bloco="${idx}">
            <div class="comodato-cliente-head">
                <span class="section-label" style="margin:0">Cliente ${idx + 1}${b.pendencia ? ' <span class="cmd-tag-pend">aguardando conferência</span>' : ''}</span>
                ${blocos.length > 1 ? `<button type="button" class="text-link comodato-remove-cliente" data-idx="${idx}">🗑️ Remover</button>` : ''}
            </div>
            <div class="form-group">
                <label>1. Documento</label>
                ${documentoHtml(b, idx)}
                <input type="file" id="com-doc-${idx}" accept="application/pdf,image/*" hidden>
            </div>
            <div class="form-group">
                <label for="com-cliente-${idx}">2. Cliente</label>
                <div class="searchable-select">
                    <input type="text" id="com-cliente-${idx}" value="${escapeHtml(b.cliente)}" placeholder="Pesquise o cliente" autocomplete="off">
                    <div class="searchable-select-menu" id="com-cliente-${idx}-menu"></div>
                </div>
                ${avisoClienteHtml(b)}
            </div>
            <div class="comodato-equip-list">
                <label>3. Equipamento e quantidade</label>
                ${l && l.equipamentos.length ? `<p class="cmd-lido cmd-ok">✓ Preenchido pelo documento — confira as quantidades.</p>` : ''}
                ${l && !l.equipamentos.length ? `<p class="cmd-lido cmd-warn">Não achei nenhum equipamento da lista no documento — escolha abaixo.</p>` : ''}
                ${lidosNaoCasados ? `
                <details class="cmd-texto-lido" open>
                    <summary>Itens do documento que não estão na lista (${l.naoCasadas.length})</summary>
                    <ul>${l.naoCasadas.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul>
                </details>` : ''}
                ${itensCardapio.length ? `
                <div class="comodato-cardapio-grid">
                    ${itensCardapio.map((it) => {
                        const eq = b.equipamentos.find((e) => e.nome === it.nome);
                        const qty = eq ? eq.quantidade : 0;
                        return `
                        <div class="comodato-cardapio-card${qty > 0 ? ' is-selected' : ''}">
                            ${b.lidos.has(it.nome) && qty > 0 ? '<span class="cmd-lido-badge">lido</span>' : ''}
                            <div class="comodato-cardapio-photo">${it.fotoUrl ? `<img src="${escapeHtml(it.fotoUrl)}" alt="${escapeHtml(nomeEquipamentoExibicao(it.nome))}" loading="lazy">` : fieldIconSvg('wrench')}</div>
                            <strong class="comodato-cardapio-nome">${escapeHtml(nomeEquipamentoExibicao(it.nome))}</strong>
                            ${it.descricao ? `<p class="comodato-cardapio-desc">${escapeHtml(it.descricao)}</p>` : ''}
                            <div class="comodato-qty-stepper">
                                <button type="button" class="comodato-qty-minus" data-nome="${escapeHtml(it.nome)}" aria-label="Diminuir quantidade">−</button>
                                <span class="comodato-qty-value">${qty}</span>
                                <button type="button" class="comodato-qty-plus" data-nome="${escapeHtml(it.nome)}" aria-label="Aumentar quantidade">+</button>
                            </div>
                        </div>`;
                    }).join('')}
                </div>
                ` : '<p class="field-helper-text">Nenhum equipamento cadastrado ainda (Admin &gt; Listas).</p>'}
                ${l && l.texto ? `<details class="cmd-texto-lido"><summary>Ver texto lido do documento</summary><pre>${escapeHtml(l.texto)}</pre></details>` : ''}
            </div>
            <div class="form-group">
                <label for="com-data-${idx}">4. Data da instalação${l && l.data ? ' <span class="cmd-lido-badge cmd-inline">lida</span>' : ''}</label>
                <input type="date" id="com-data-${idx}" value="${escapeHtml(b.dataInstalacao)}">
            </div>
            ${b.observacaoAberta || b.observacao ? `
                <div class="form-group">
                    <label for="com-obs-${idx}">5. Observação (opcional)</label>
                    <textarea id="com-obs-${idx}" rows="2" placeholder="Algo importante sobre esse comodato?">${escapeHtml(b.observacao)}</textarea>
                </div>
            ` : `<button type="button" class="text-link comodato-add-obs">+ 5. Adicionar observação (opcional)</button>`}
        </div>`;
    }

    function aplicarCliente(b, nome) {
        b.cliente = nome;
        const match = findClienteByNome(clientes, nome);
        b.clienteDaBase = !!match;
        if (match) { b.cidade = match.cidade || ''; b.areaAtuacao = match.areaAtuacao || ''; }
        // Ambíguo/não encontrado no documento, ou cliente digitado fora da
        // base: vai pro admin conferir.
        const st = b.leitura ? b.leitura.cliente.status : '';
        b.pendencia = !match ? 'Cliente digitado fora da base'
            : st === 'ambiguo' ? 'Cliente escolhido entre opções parecidas do documento'
            : st === 'nao_encontrado' ? 'Cliente do documento não encontrado na base — escolhido manualmente'
            : '';
    }

    async function lerDocumento(b, file) {
        b.erroLeitura = ''; b.leitura = null; b.lidos = new Set();
        try {
            b.arquivo = await prepararArquivo(file);
        } catch (e) { showToast(e.message || 'Arquivo inválido.', true); b.arquivo = null; render(); return; }
        b.lendo = true; render();
        try {
            const r = await callAPI('lerDocumentoComodato', { user: state.currentUser, arquivo: b.arquivo.dataUrl, nome: b.arquivo.nome, equipamentos: itensCardapio.map((it) => it.nome) });
            if (!r || r.status !== 'success') throw new Error((r && r.message) || 'Não foi possível ler o documento.');
            const l = r.leitura;
            b.leitura = l;
            if (l.cliente.status === 'encontrado' && l.cliente.cliente) {
                const naBase = findClienteByNome(clientes, l.cliente.cliente.nome) || findClienteByNome(clientes, l.cliente.cliente.nomeFantasia);
                aplicarCliente(b, naBase ? (naBase.nomeFantasia || naBase.nome) : l.cliente.cliente.nome);
            } else {
                b.pendencia = l.cliente.status === 'ambiguo' ? 'Cliente ambíguo no documento' : 'Cliente do documento não encontrado na base';
            }
            if (l.equipamentos.length) {
                b.equipamentos = l.equipamentos.map((e) => ({ nome: e.nome, quantidade: Math.max(1, Number(e.quantidade) || 1) }));
                b.lidos = new Set(l.equipamentos.map((e) => e.nome));
            }
            if (l.data) b.dataInstalacao = l.data;
        } catch (e) {
            b.erroLeitura = (e && e.message) || 'Não foi possível ler o documento.';
        }
        b.lendo = false;
        render();
    }

    function wireBloco(b, idx) {
        const card = mainContent.querySelector(`.comodato-cliente-card[data-bloco="${idx}"]`);
        if (!card) return;
        const fileInput = card.querySelector(`#com-doc-${idx}`);
        fileInput.addEventListener('change', () => { const f = fileInput.files && fileInput.files[0]; if (f) lerDocumento(b, f); });
        card.querySelector('.cmd-doc-trocar')?.addEventListener('click', () => fileInput.click());

        initializeSearchableInput({
            input: card.querySelector(`#com-cliente-${idx}`),
            menu: card.querySelector(`#com-cliente-${idx}-menu`),
            items: clientes.map((c) => clienteSearchItem(c)),
            allowFreeText: true,
            onSelect: (value) => { aplicarCliente(b, value); render(); }
        });
        card.querySelector(`#com-cliente-${idx}`).addEventListener('input', (e) => { b.cliente = e.target.value; b.clienteDaBase = false; });
        card.querySelectorAll('[data-cand]').forEach((btn) => btn.addEventListener('click', () => {
            const cand = b.leitura.cliente.candidatos[Number(btn.dataset.cand)];
            const naBase = findClienteByNome(clientes, cand.nome);
            aplicarCliente(b, naBase ? (naBase.nomeFantasia || naBase.nome) : cand.nome);
            render();
        }));

        card.querySelector(`#com-data-${idx}`).addEventListener('input', (e) => { b.dataInstalacao = e.target.value; });
        card.querySelector(`#com-obs-${idx}`)?.addEventListener('input', (e) => { b.observacao = e.target.value; });
        card.querySelector('.comodato-add-obs')?.addEventListener('click', () => { b.observacaoAberta = true; render(); });
        card.querySelector('.comodato-remove-cliente')?.addEventListener('click', () => { blocos.splice(idx, 1); render(); });
        card.querySelectorAll('.comodato-qty-minus').forEach((btn) => btn.addEventListener('click', () => {
            const nome = btn.dataset.nome;
            const eq = b.equipamentos.find((e) => e.nome === nome);
            if (!eq) return;
            eq.quantidade -= 1;
            if (eq.quantidade <= 0) b.equipamentos = b.equipamentos.filter((e) => e.nome !== nome);
            render();
        }));
        card.querySelectorAll('.comodato-qty-plus').forEach((btn) => btn.addEventListener('click', () => {
            const nome = btn.dataset.nome;
            let eq = b.equipamentos.find((e) => e.nome === nome);
            if (!eq) { eq = { nome, quantidade: 0 }; b.equipamentos.push(eq); }
            eq.quantidade += 1;
            render();
        }));
    }

    function validar() {
        for (const b of blocos) {
            if (b.lendo) { showToast('Espere terminar a leitura do documento.', true); return false; }
            if (!b.cliente.trim()) { showToast('Informe o cliente em cada bloco.', true); return false; }
            if (!b.dataInstalacao) { showToast('Informe a data da instalação.', true); return false; }
            if (!b.equipamentos.some((e) => e.nome.trim())) { showToast(`Informe ao menos um equipamento para ${b.cliente}.`, true); return false; }
        }
        return true;
    }

    // Nunca envia direto: mostra o resumo (o que vai ser registrado e pra
    // qual contrato vai cada anexo) e só envia depois do "Confirmar".
    async function conferir(btn) {
        if (!validar()) return;
        const comArquivo = blocos.filter((b) => b.arquivo);
        let destinos = [];
        if (comArquivo.length) {
            if (!navigator.onLine) { showToast('Sem internet — o envio com anexo precisa de conexão.', true); return; }
            setSaving(true, btn, 'Conferindo...');
            const r = await callAPI('verificarAnexoComodato', { user: state.currentUser, itens: comArquivo.map((b) => ({ cliente: b.cliente.trim(), hash: b.arquivo.hash, nome: b.arquivo.nome })) }).catch((e) => ({ status: 'error', message: e.message }));
            setSaving(false, btn);
            if (!r || r.status !== 'success') { showToast((r && r.message) || 'Não foi possível conferir o contrato do cliente.', true); return; }
            destinos = r.itens;
        }
        const destinoDe = (b) => destinos[comArquivo.indexOf(b)];
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div class="modal-card cmd-modal" role="dialog" aria-modal="true">
                <h3>Confira antes de enviar</h3>
                ${blocos.map((b, i) => {
                    const d = b.arquivo ? destinoDe(b) : null;
                    const destinoTxt = !b.arquivo ? 'Sem documento anexado.'
                        : d.contratos.length === 1 ? `📎 Vai para o contrato de <b>${escapeHtml(d.contratos[0].cliente)}</b>${d.contratos[0].unidade ? ` (${escapeHtml(d.contratos[0].unidade)})` : ''}.`
                        : d.contratos.length > 1 ? '📎 Cliente tem mais de um contrato — o anexo fica guardado e o admin escolhe.'
                        : '📎 Cliente sem contrato — o anexo fica guardado, aguardando conferência (nenhum contrato é criado).';
                    return `
                    <div class="cmd-rev">
                        <p class="cmd-rev-cli"><b>${escapeHtml(b.cliente)}</b>${b.pendencia ? ' <span class="cmd-tag-pend">aguardando conferência</span>' : ''}</p>
                        <p class="cmd-rev-l">${b.equipamentos.map((e) => `${e.quantidade}× ${escapeHtml(nomeEquipamentoExibicao(e.nome))}`).join(', ')} · ${escapeHtml(b.dataInstalacao.split('-').reverse().join('/'))}</p>
                        <p class="cmd-rev-l">${destinoTxt}</p>
                        ${d && d.duplicado ? `
                        <div class="cmd-aviso">
                            <p><b>Esse arquivo já está nesse contrato</b> (“${escapeHtml(d.duplicado.nome)}”${d.duplicado.data ? `, ${escapeHtml(d.duplicado.data)}` : ''}).</p>
                            <label class="cmd-radio"><input type="radio" name="cmd-dup-${i}" value="nao" checked> Não anexar de novo (usa o que já está lá)</label>
                            <label class="cmd-radio"><input type="radio" name="cmd-dup-${i}" value="sim"> Anexar mesmo assim</label>
                        </div>` : ''}
                    </div>`;
                }).join('')}
                <div class="cmd-modal-acoes">
                    <button type="button" class="secondary-button" data-x>Voltar e corrigir</button>
                    <button type="button" class="primary-button" data-ok>Confirmar e enviar</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        overlay.querySelector('[data-x]').addEventListener('click', () => overlay.remove());
        overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
        overlay.querySelector('[data-ok]').addEventListener('click', async (e) => {
            const forcar = blocos.map((b, i) => overlay.querySelector(`input[name="cmd-dup-${i}"]:checked`)?.value === 'sim');
            const ok = await enviar(e.currentTarget, forcar);
            if (ok) overlay.remove();
        });
    }

    async function enviar(btn, forcar) {
        setSaving(true, btn, 'Enviando...');
        const payload = {
            user: state.currentUser,
            clientes: blocos.map((b) => ({
                cliente: b.cliente.trim(), cidade: b.cidade, areaAtuacao: b.areaAtuacao,
                dataInstalacao: b.dataInstalacao, observacao: b.observacao.trim(), pendencia: b.pendencia,
                equipamentos: b.equipamentos.filter((e) => e.nome.trim()).map((e) => ({ nome: e.nome.trim(), quantidade: e.quantidade }))
            }))
        };
        try {
            const temArquivo = blocos.some((b) => b.arquivo);
            const res = temArquivo
                ? await callAPI('createComodatoLote', payload)
                : await attemptOrQueue('createComodatoLote', payload, { entity: 'comodatos', tempId: 'temp_' + Date.now() });
            if (res.status === 'queued') {
                setSaving(false, btn);
                showToast('Sem conexão — será enviado assim que voltar.');
                navigateTo(isAdminOrGerenteUser() && COMODATOS_TELA_ATIVA ? 'comodatos' : 'dashboard');
                return true;
            }
            if (res.status !== 'success') { setSaving(false, btn); showToast(res.message || 'Erro ao enviar.', true); return false; }
            // Anexos: um por vez (arquivo pesado não vai junto com o lote).
            const avisos = [];
            for (let i = 0; i < blocos.length; i++) {
                const b = blocos[i];
                if (!b.arquivo) continue;
                setSaving(true, btn, `Anexando ${i + 1}/${blocos.length}...`);
                const r = await callAPI('anexarArquivoComodato', {
                    user: state.currentUser, loteId: res.loteId, cliente: b.cliente.trim(),
                    arquivo: b.arquivo.dataUrl, nome: b.arquivo.nome, hash: b.arquivo.hash, forcar: !!forcar[i]
                }).catch((e) => ({ status: 'error', message: e.message }));
                if (!r || r.status !== 'success') avisos.push(`${b.cliente}: anexo não enviado (${(r && r.message) || 'erro'})`);
                else if (r.resultado === 'sem_contrato' || r.resultado === 'varios_contratos') avisos.push(`${b.cliente}: aguardando conferência`);
            }
            setSaving(false, btn);
            showToast(avisos.length ? `Comodato registrado. ${avisos.join(' · ')}` : 'Comodato registrado e anexado ao contrato!', avisos.some((a) => /não enviado/.test(a)));
            navigateTo(isAdminOrGerenteUser() && COMODATOS_TELA_ATIVA ? 'comodatos' : 'dashboard');
            return true;
        } catch (e) {
            setSaving(false, btn);
            showToast(e.message || 'Erro ao enviar.', true);
            return false;
        }
    }

    render();
}

// ── Painel admin ─────────────────────────────────────────────────────────
// "Ativo"/"ativo"/" ATIVO " — tudo conta como ativo (planilha editada à mão).
const ehAtivo = (st) => String(st || '').trim().toLowerCase() === 'ativo';

function agruparComodatos(comodatos) {
    const grupos = new Map();
    comodatos.forEach((c) => {
        const key = `${c.loteId}__${c.cliente}`;
        if (!grupos.has(key)) {
            grupos.set(key, {
                key, loteId: c.loteId, cliente: c.cliente, cidade: c.cidade, vendedor: c.vendedor,
                dataInstalacao: c.dataInstalacao, dataRetirada: c.dataRetirada, observacao: c.observacao,
                visitaId: c.visitaId, contratoUrl: c.contratoUrl, status: ehAtivo(c.status) ? 'Ativo' : (c.status || 'Retirado'), itens: [],
                origem: c.origem || '', anexoUrl: c.anexoUrl || '', anexoNome: c.anexoNome || '',
                contratoId: c.contratoId || '', pendencia: c.pendencia || '', criadoEm: c.criadoEm || ''
            });
        }
        const g = grupos.get(key);
        g.itens.push(c);
        // Se algum item do grupo ainda está ativo, o grupo aparece como ativo.
        if (ehAtivo(c.status)) g.status = 'Ativo';
        if (c.pendencia && !g.pendencia) g.pendencia = c.pendencia;
    });
    return Array.from(grupos.values()).sort((a, b) => (dataDe(b.dataInstalacao) || 0) - (dataDe(a.dataInstalacao) || 0) || Number(b.loteId) - Number(a.loteId));
}

// DataInstalacao chega como 'aaaa-mm-dd' (campo de data) ou 'dd/mm/aaaa'.
function dataDe(v) {
    const s = String(v || '').trim();
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
    return null;
}
function dataBR(v) {
    const d = dataDe(v);
    return d ? `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}` : String(v || '');
}
function inicioDaSemana(ref = new Date()) {
    const d = new Date(ref); d.setHours(0, 0, 0, 0);
    const dow = (d.getDay() + 6) % 7; // segunda = 0
    d.setDate(d.getDate() - dow);
    return d;
}
const DIAS_SEMANA = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'];

let comodatoAba = 'semana';
let comodatoBusca = '';

export async function renderComodatosAdminPage() {
    const _navOk = navegacaoAtiva();
    ensureStyles('comodatos');
    const mainContent = document.getElementById('main-content');
    mainContent.innerHTML = loadingState('🔧', 'Carregando comodatos...');

    const [res, lembretesRes, ctRes] = await Promise.all([
        callAPI('getComodatos', { user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message })),
        callAPI('getLembretesAdmin', { user: state.currentUser }).catch(() => ({ status: 'error', lembretes: [] })),
        callAPI('getContratos', { user: state.currentUser }).catch(() => ({ status: 'error', contratos: [] }))
    ]);
    if (!_navOk()) return;
    if (res.status !== 'success') {
        mainContent.innerHTML = `<p class="error-message">${escapeHtml(res.message || 'Erro ao carregar.')}</p>`;
        return;
    }
    state.comodatos = res.comodatos || [];
    state.comodatoContratos = (ctRes && ctRes.status === 'success') ? (ctRes.contratos || []) : [];
    state.comodatoLembretesStatus = lembretesStatusFromLista(lembretesRes.lembretes || []);
    fillComodatosAdmin(mainContent);
}

// Mapeia os lembretes de sistema já ativos (Pendente) pela Origem — usado
// só pra mostrar "já está ativo" nos botões.
function lembretesStatusFromLista(lembretes) {
    const porOrigem = {};
    (lembretes || []).forEach((l) => {
        if (l.origem && l.status === 'Pendente') porOrigem[l.origem] = l;
    });
    return porOrigem;
}

const normCli = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Contratos que já têm documento de comodato (anexo "via ..." do link ou
// arquivo com "comodato" no nome) mas nenhum registro aqui — aparecem como
// "via Contrato", pra não precisar cadastrar de novo.
function gruposDosContratos(grupos) {
    const jaTem = new Set(grupos.map((g) => normCli(g.cliente)));
    const out = [];
    (state.comodatoContratos || []).forEach((c) => {
        if (jaTem.has(normCli(c.cliente))) return;
        const docs = (c.anexos || []).filter((a) => /comodato/i.test(a.nome || '') || /^via /i.test(a.origem || ''));
        if (!docs.length && !/comodato/i.test(c.anexo || '')) return;
        const doc = docs[docs.length - 1] || { nome: 'Contrato', url: c.anexo };
        out.push({
            key: 'ct__' + c.id, loteId: '', cliente: c.cliente, cidade: c.cidade, vendedor: c.vendedor,
            dataInstalacao: doc.data || c.inicio || c.data || '', status: String(c.ativo).toLowerCase().startsWith('n') ? 'Retirado' : 'Ativo',
            itens: [], origem: 'contrato', anexoUrl: doc.url || '', anexoNome: doc.nome || '', contratoId: c.id, pendencia: '', doContrato: true
        });
    });
    return out;
}

function fillComodatosAdmin(mainContent) {
    const gruposReg = agruparComodatos(state.comodatos || []);
    const grupos = [...gruposReg, ...gruposDosContratos(gruposReg)];
    const ini = inicioDaSemana();
    const fim = new Date(ini); fim.setDate(fim.getDate() + 7);
    const daSemana = grupos.filter((g) => { const d = dataDe(g.dataInstalacao); return d && d >= ini && d < fim; });
    const ativos = grupos.filter((g) => g.status === 'Ativo');
    const retirados = grupos.filter((g) => g.status !== 'Ativo');
    const pendentes = gruposReg.filter((g) => g.pendencia);
    // Contadores do topo saem da MESMA lista da aba Ativos (antes o de
    // equipamentos lia as linhas cruas e o de clientes lia os cartões —
    // por isso chegavam a divergir).
    const totalEquipamentosAtivos = ativos.reduce((sum, g) => sum + g.itens.filter((it) => ehAtivo(it.status)).reduce((s2, it) => s2 + (Number(it.quantidade) || 1), 0), 0);
    const clientesAtivos = new Set(ativos.map((g) => normCli(g.cliente))).size;
    const soNoContrato = ativos.filter((g) => g.doContrato).length;

    const q = normCli(comodatoBusca);
    const casaBusca = (g) => !q || normCli(g.cliente).includes(q) || g.itens.some((it) => normCli(nomeEquipamentoExibicao(it.equipamento)).includes(q) || normCli(it.equipamento).includes(q));
    const base = comodatoAba === 'semana' ? daSemana : comodatoAba === 'retirados' ? retirados : ativos;
    const visiveis = base.filter(casaBusca);

    let listaHtml = '';
    if (!visiveis.length) {
        listaHtml = `
            <div class="empty-state">
                <span class="empty-state-icon comodato-empty-icon" aria-hidden="true">${NAV_ICON_SVG.comodatos}</span>
                <p>${q ? 'Nada encontrado com essa busca.' : comodatoAba === 'semana' ? 'Nenhum comodato nesta semana ainda.' : comodatoAba === 'retirados' ? 'Nenhum equipamento retirado ainda.' : 'Nenhum comodato ativo no momento.'}</p>
            </div>`;
    } else if (comodatoAba === 'semana') {
        const porDia = new Map();
        visiveis.forEach((g) => {
            const d = dataDe(g.dataInstalacao);
            const k = d.toDateString();
            if (!porDia.has(k)) porDia.set(k, { d, itens: [] });
            porDia.get(k).itens.push(g);
        });
        listaHtml = Array.from(porDia.values()).sort((a, b) => b.d - a.d).map(({ d, itens }) => `
            <div class="cmd-dia">
                <p class="cmd-dia-titulo">${DIAS_SEMANA[(d.getDay() + 6) % 7]}, ${dataBR(d.toISOString().slice(0, 10))} <span>${itens.length}</span></p>
                ${itens.map((g) => grupoCardHtml(g)).join('')}
            </div>`).join('');
    } else {
        listaHtml = visiveis.map((g) => grupoCardHtml(g)).join('');
    }

    const fimSemana = new Date(fim); fimSemana.setDate(fimSemana.getDate() - 1);
    mainContent.innerHTML = `
        <div class="page-header">
            <div class="page-header-title-group">
                <span class="page-header-icon" style="background:${TILE_CORES.comodatos}" aria-hidden="true">${NAV_ICON_SVG.comodatos}</span>
                <div>
                    <h2>Comodatos de Equipamento</h2>
                    <p class="page-subtitle">Semana de ${dataBR(ini.toISOString().slice(0, 10)).slice(0, 5)} a ${dataBR(fimSemana.toISOString().slice(0, 10)).slice(0, 5)} · o que o Kadu envia pelo link aparece aqui sozinho.</p>
                </div>
            </div>
            <div class="header-actions-group">
                <button type="button" class="primary-btn" id="comodato-registrar-admin">+ Registrar comodato</button>
            </div>
        </div>

        <div class="comodato-stats-row">
            <div class="comodato-stat-tile"><span class="comodato-stat-label">Equipamentos ativos</span><span class="comodato-stat-value">${totalEquipamentosAtivos}</span>${soNoContrato ? `<span class="cmd-stat-nota">+ ${soNoContrato} cliente${soNoContrato === 1 ? '' : 's'} com equipamento só no contrato</span>` : ''}</div>
            <div class="comodato-stat-tile"><span class="comodato-stat-label">Clientes ativos</span><span class="comodato-stat-value">${clientesAtivos}</span>${clientesAtivos !== ativos.length ? `<span class="cmd-stat-nota">${ativos.length} registros na aba Ativos</span>` : ''}</div>
        </div>

        ${pendentes.length ? `<div class="cmd-pend-banner">⚠️ <b>${pendentes.length}</b> registro${pendentes.length > 1 ? 's' : ''} aguardando conferência — toque em “Conferir” no cartão.</div>` : ''}

        <div class="cmd-abas" role="tablist">
            <button type="button" role="tab" class="cmd-aba${comodatoAba === 'semana' ? ' is-on' : ''}" data-aba="semana" aria-selected="${comodatoAba === 'semana'}">Esta semana <span>${daSemana.length}</span></button>
            <button type="button" role="tab" class="cmd-aba${comodatoAba === 'ativos' ? ' is-on' : ''}" data-aba="ativos" aria-selected="${comodatoAba === 'ativos'}">Ativos <span>${ativos.length}</span></button>
            <button type="button" role="tab" class="cmd-aba${comodatoAba === 'retirados' ? ' is-on' : ''}" data-aba="retirados" aria-selected="${comodatoAba === 'retirados'}">Retirados <span>${retirados.length}</span></button>
        </div>
        <input type="search" id="cmd-busca" class="cmd-busca" placeholder="Buscar cliente ou equipamento..." value="${escapeHtml(comodatoBusca)}" aria-label="Buscar cliente ou equipamento">

        <div id="comodato-lista">${listaHtml}</div>

        <details class="card comodato-links-card cmd-links">
            <summary class="cmd-links-titulo">🔗 Links para o Kadu <span>preencher a semana e conferência</span></summary>
            <div class="comodato-link-row">
                <span class="comodato-link-label"><span class="item-name-icon" aria-hidden="true">${fieldIconSvg('clipboard')}</span> Preencher a semana (com leitura do documento)</span>
                <div class="comodato-link-actions">
                    <button type="button" class="mini-button" id="comodato-copiar-link">Copiar link</button>
                    ${lembreteStatusBotaoHtml('comodato-semanal', 'comodato-ativar-semanal', 'Ativar lembrete semanal', 'Lembrete semanal')}
                </div>
            </div>
            <div class="comodato-link-row">
                <span class="comodato-link-label"><span class="item-name-icon" aria-hidden="true">${fieldIconSvg('search')}</span> Conferência periódica</span>
                <div class="comodato-link-actions">
                    <button type="button" class="mini-button" id="comodato-copiar-conferencia-link">Copiar link</button>
                    ${lembreteStatusBotaoHtml('comodato-conferencia', 'comodato-ativar-conferencia', 'Ativar conferência mensal', 'Conferência mensal')}
                </div>
            </div>
        </details>
    `;

    mainContent.querySelectorAll('[data-aba]').forEach((btn) => btn.addEventListener('click', () => {
        comodatoAba = btn.dataset.aba;
        fillComodatosAdmin(mainContent);
    }));
    const busca = document.getElementById('cmd-busca');
    busca.addEventListener('input', () => {
        comodatoBusca = busca.value;
        const pos = busca.selectionStart;
        fillComodatosAdmin(mainContent);
        const nb = document.getElementById('cmd-busca');
        nb.focus(); try { nb.setSelectionRange(pos, pos); } catch (e) { /* ok */ }
    });
    document.getElementById('comodato-registrar-admin')?.addEventListener('click', () => navigateTo('comodato-preencher'));
    document.getElementById('comodato-ativar-semanal')?.addEventListener('click', (e) => ativarLembreteSistema(mainContent, e.currentTarget, 'comodato-semanal'));
    document.getElementById('comodato-ativar-conferencia')?.addEventListener('click', (e) => ativarLembreteSistema(mainContent, e.currentTarget, 'comodato-conferencia'));
    document.getElementById('comodato-copiar-link').addEventListener('click', () => copiarLink('comodato-preencher'));
    document.getElementById('comodato-copiar-conferencia-link').addEventListener('click', () => copiarLink('comodato-conferencia'));

    const acha = (k) => grupos.find((x) => x.key === k);
    mainContent.querySelectorAll('[data-obs-grupo]').forEach((btn) => btn.addEventListener('click', () => { const g = acha(btn.dataset.obsGrupo); if (g) showObservacaoPopup(g); }));
    mainContent.querySelectorAll('[data-retirar-grupo]').forEach((btn) => btn.addEventListener('click', () => marcarRetirado(btn, grupos)));
    mainContent.querySelectorAll('[data-contrato-grupo]').forEach((btn) => btn.addEventListener('click', () => { const g = acha(btn.dataset.contratoGrupo); if (g) abrirModalContrato(g); }));
    mainContent.querySelectorAll('[data-editar-grupo]').forEach((btn) => btn.addEventListener('click', () => { const g = acha(btn.dataset.editarGrupo); if (g) abrirEditarComodato(g); }));
    mainContent.querySelectorAll('[data-excluir-grupo]').forEach((btn) => btn.addEventListener('click', () => { const g = acha(btn.dataset.excluirGrupo); if (g) excluirComodato(g); }));
    mainContent.querySelectorAll('[data-conferir-grupo]').forEach((btn) => btn.addEventListener('click', () => { const g = acha(btn.dataset.conferirGrupo); if (g) abrirConferirPendencia(g); }));
    mainContent.querySelectorAll('[data-visita-grupo]').forEach((btn) => btn.addEventListener('click', () => navigateTo('visit-detail', { id: btn.dataset.visitaGrupo })));
    mainContent.querySelectorAll('[data-ver-contrato]').forEach((btn) => btn.addEventListener('click', () => navigateTo('contrato-detail', { id: btn.dataset.verContrato })));
    mainContent.querySelectorAll('[data-abrir-url]').forEach((btn) => btn.addEventListener('click', () => window.open(btn.dataset.abrirUrl, '_blank', 'noopener')));
}

function copiarLink(page) {
    const link = `${window.location.origin}/?goto=${page}`;
    navigator.clipboard.writeText(link)
        .then(() => showToast('Link copiado!'))
        .catch(() => showToast('Não foi possível copiar.', true));
}

// Lembrete de sistema já ativo: mostra a próxima data. Se essa data JÁ
// PASSOU, não pode aparecer verde como "ativo" — vira aviso de atrasado.
function lembreteStatusBotaoHtml(origem, id, labelAtivar, labelAtivo) {
    const l = (state.comodatoLembretesStatus || {})[origem];
    if (l) {
        const alvo = dataDe(l.dataAlvo);
        const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
        if (alvo && alvo < hoje) {
            return `<span class="comodato-lembrete-ativo-tag is-atrasado">⚠️ ${escapeHtml(labelAtivo)} atrasado — era ${escapeHtml(dataBR(l.dataAlvo))}</span>`;
        }
        return `<span class="comodato-lembrete-ativo-tag">${fieldIconSvg('check')} ${escapeHtml(labelAtivo)} — próximo em ${escapeHtml(dataBR(l.dataAlvo))}</span>`;
    }
    return `<button type="button" class="mini-button" id="${id}">${fieldIconSvg('bell')} ${labelAtivar}</button>`;
}

async function ativarLembreteSistema(mainContent, btn, tipo) {
    setSaving(true, btn, 'Ativando...');
    try {
        const res = await callAPI('criarLembreteSistemaComodato', { user: state.currentUser, tipo });
        if (res.status !== 'success') { setSaving(false, btn); showToast(res.message || 'Erro.', true); return; }
        state.comodatoLembretesStatus = state.comodatoLembretesStatus || {};
        state.comodatoLembretesStatus[tipo] = res.lembrete;
        showToast(res.jaExistia ? `Já estava ativo (próximo em ${res.lembrete.dataAlvo}).` : `Ativado! Próximo em ${res.lembrete.dataAlvo}.`);
        fillComodatosAdmin(mainContent);
    } catch (e) {
        setSaving(false, btn);
        showToast(e.message || 'Erro.', true);
    }
}

function primeiroNome(n) {
    const p = String(n || '').trim().split(/\s+/)[0] || '';
    return p ? p[0].toUpperCase() + p.slice(1).toLowerCase() : '';
}
function origemTxt(g) {
    if (g.doContrato) return 'via Contrato';
    if (g.origem === 'link') return `via ${primeiroNome(g.vendedor) || 'Kadu'} (link)`;
    if (g.origem === 'app') return `registrado no app${g.vendedor ? ' por ' + primeiroNome(g.vendedor) : ''}`;
    return g.vendedor ? `por ${primeiroNome(g.vendedor)}` : '';
}

function grupoCardHtml(g) {
    const isAtivo = g.status === 'Ativo';
    const chips = g.itens.length
        ? g.itens.map((it) => `<span class="comodato-item-chip">${escapeHtml(nomeEquipamentoExibicao(it.equipamento))} ×${it.quantidade}</span>`).join('')
        : '<span class="comodato-item-chip cmd-chip-muted">equipamentos no contrato</span>';
    const selo = g.pendencia
        ? '<span class="cmd-selo is-pend">Aguardando conferência</span>'
        : isAtivo ? '<span class="cmd-selo is-ativo">Ativo</span>' : '<span class="cmd-selo is-retirado">Retirado</span>';
    const verContrato = g.contratoId
        ? `<button type="button" class="mini-button" data-ver-contrato="${escapeHtml(g.contratoId)}">${fieldIconSvg('file')} Ver contrato</button>`
        : g.contratoUrl ? `<button type="button" class="mini-button" data-abrir-url="${escapeHtml(g.contratoUrl)}">${fieldIconSvg('file')} Ver contrato</button>` : '';
    const gerar = !g.doContrato && !g.contratoUrl && !g.contratoId
        ? `<button type="button" class="primary-btn cmd-gerar" data-contrato-grupo="${escapeHtml(g.key)}">${fieldIconSvg('file')} Gerar contrato</button>` : '';
    return `
        <div class="card comodato-grupo-card${g.pendencia ? ' is-pend' : ''}">
            <div class="comodato-grupo-top">
                <span class="comodato-avatar">${escapeHtml((g.cliente || '?').slice(0, 2).toUpperCase())}</span>
                <div class="comodato-grupo-info">
                    <span class="item-name">${escapeHtml(g.cliente)}</span>
                    <span class="item-meta">${isAtivo ? 'Instalado' : 'Retirado'} em ${escapeHtml(dataBR(isAtivo ? g.dataInstalacao : (g.dataRetirada || g.dataInstalacao)))}${origemTxt(g) ? ' · ' + escapeHtml(origemTxt(g)) : ''}</span>
                </div>
                ${selo}
            </div>
            <div class="comodato-grupo-itens">${chips}</div>
            ${g.pendencia ? `<p class="cmd-pend-motivo">${escapeHtml(g.pendencia)}</p>` : ''}
            ${g.anexoUrl ? `<button type="button" class="cmd-anexo" data-abrir-url="${escapeHtml(g.anexoUrl)}">📎 ${escapeHtml(g.anexoNome || 'Documento')}</button>` : ''}
            <div class="cmd-acoes">
                ${g.pendencia ? `<button type="button" class="primary-btn cmd-gerar" data-conferir-grupo="${escapeHtml(g.key)}">Conferir</button>` : gerar}
                ${verContrato}
                ${g.visitaId ? `<button type="button" class="mini-button" data-visita-grupo="${escapeHtml(g.visitaId)}">${fieldIconSvg('clipboard')} Ver visita</button>` : ''}
                ${g.observacao ? `<button type="button" class="mini-button" data-obs-grupo="${escapeHtml(g.key)}">${fieldIconSvg('note')} Observação</button>` : ''}
                ${!g.doContrato ? `<button type="button" class="mini-button" data-editar-grupo="${escapeHtml(g.key)}">${actionIcon('edit', 14)} Editar</button>` : ''}
                ${isAtivo && !g.doContrato ? `<button type="button" class="text-link cmd-retirar" data-retirar-grupo="${escapeHtml(g.key)}">Marcar retirado</button>` : ''}
                ${!g.doContrato ? `<button type="button" class="text-link cmd-excluir" data-excluir-grupo="${escapeHtml(g.key)}">Excluir</button>` : ''}
            </div>
        </div>`;
}

function dataInput(v) {
    const d = dataDe(v);
    return d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : '';
}

// Editar: cliente, data, observação e equipamentos (quantidade 0 tira o
// item; dá pra acrescentar equipamento da lista). Visita, anexo e contrato
// ligados continuam iguais.
async function abrirEditarComodato(g) {
    const itens = g.itens.map((it) => ({ id: it.id, nome: it.equipamento, quantidade: it.quantidade }));
    let lista = [];
    try {
        const [fd, cat] = await Promise.all([ensureFormData(), callAPI('getComodatoCatalogo', { user: state.currentUser }).catch(() => null)]);
        const nomesCat = ((cat && cat.status === 'success') ? cat.itens : []).map((x) => x.nome);
        lista = Array.from(new Set([...nomesCat, ...((fd && fd.data && fd.data.equipamentos) || [])]));
        var clientesFd = (fd && fd.data && fd.data.clientes) || [];
    } catch (e) { var clientesFd = []; }
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const desenharItens = () => {
        overlay.querySelector('#ed-itens').innerHTML = itens.map((it, i) => `
            <div class="cmd-ed-item${it.quantidade === 0 ? ' is-off' : ''}">
                <span>${escapeHtml(nomeEquipamentoExibicao(it.nome))}${it.quantidade === 0 ? ' <small>(sai)</small>' : ''}</span>
                <div class="comodato-qty-stepper">
                    <button type="button" data-ed-menos="${i}" aria-label="Diminuir">−</button>
                    <span class="comodato-qty-value">${it.quantidade}</span>
                    <button type="button" data-ed-mais="${i}" aria-label="Aumentar">+</button>
                </div>
            </div>`).join('');
        overlay.querySelectorAll('[data-ed-menos]').forEach((b) => b.addEventListener('click', () => { const it = itens[Number(b.dataset.edMenos)]; it.quantidade = Math.max(0, it.quantidade - 1); desenharItens(); }));
        overlay.querySelectorAll('[data-ed-mais]').forEach((b) => b.addEventListener('click', () => { itens[Number(b.dataset.edMais)].quantidade += 1; desenharItens(); }));
        const sel = overlay.querySelector('#ed-add');
        const usados = new Set(itens.map((it) => it.nome));
        sel.innerHTML = '<option value="">+ Acrescentar equipamento...</option>' + lista.filter((n) => !usados.has(n)).map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(nomeEquipamentoExibicao(n))}</option>`).join('');
    };
    overlay.innerHTML = `
        <div class="modal-card newag-modal" style="max-width:440px">
            <div class="newag-modal-header">
                <span class="newag-modal-header-icon" aria-hidden="true">✏️</span>
                <h3>Editar comodato</h3>
                <button type="button" class="newag-modal-close" data-x aria-label="Fechar">✕</button>
            </div>
            <div class="newag-modal-body">
                <div class="form-group">
                    <label for="ed-cliente">Cliente</label>
                    <div class="searchable-select">
                        <input type="text" id="ed-cliente" value="${escapeHtml(g.cliente)}" autocomplete="off">
                        <div class="searchable-select-menu" id="ed-cliente-menu"></div>
                    </div>
                </div>
                <div class="form-group">
                    <label>Equipamentos</label>
                    <div id="ed-itens"></div>
                    <select id="ed-add" style="margin-top:0.4rem"></select>
                </div>
                <div class="form-group">
                    <label for="ed-data">Data da instalação</label>
                    <input type="date" id="ed-data" value="${escapeHtml(dataInput(g.dataInstalacao))}">
                </div>
                <div class="form-group">
                    <label for="ed-obs">Observação</label>
                    <textarea id="ed-obs" rows="2">${escapeHtml(g.observacao || '')}</textarea>
                </div>
                <div class="form-actions full-width" style="display:flex;gap:0.5rem">
                    <button type="button" class="secondary-button" data-x>Cancelar</button>
                    <button type="button" class="primary-button" id="ed-salvar">Salvar alterações</button>
                </div>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    overlay.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', () => overlay.remove()));
    desenharItens();
    overlay.querySelector('#ed-add').addEventListener('change', (e) => { if (e.target.value) { itens.push({ id: '', nome: e.target.value, quantidade: 1 }); desenharItens(); } });
    initializeSearchableInput({ input: overlay.querySelector('#ed-cliente'), menu: overlay.querySelector('#ed-cliente-menu'), items: clientesFd.map((c) => clienteSearchItem(c)), allowFreeText: true, onSelect: (v) => { overlay.querySelector('#ed-cliente').value = v; } });
    overlay.querySelector('#ed-salvar').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        if (!itens.some((it) => it.quantidade > 0)) { showToast('Deixe pelo menos um equipamento — ou use Excluir.', true); return; }
        const dataVal = overlay.querySelector('#ed-data').value;
        if (!dataVal) { showToast('Informe a data da instalação.', true); return; }
        setSaving(true, btn, 'Salvando...');
        const r = await callAPI('editarComodato', {
            user: state.currentUser, loteId: g.loteId, cliente: g.cliente,
            novoCliente: overlay.querySelector('#ed-cliente').value.trim(), dataInstalacao: dataVal,
            observacao: overlay.querySelector('#ed-obs').value, itens
        }).catch((err) => ({ status: 'error', message: err.message }));
        if (!r || r.status !== 'success') { setSaving(false, btn); showToast((r && r.message) || 'Não foi possível salvar.', true); return; }
        overlay.remove();
        showToast('Comodato atualizado.');
        renderComodatosAdminPage();
    });
}

// Excluir: pede confirmação mostrando o que sai. A visita gerada e o anexo
// no contrato do cliente continuam.
function excluirComodato(g) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card cmd-modal" role="dialog" aria-modal="true">
            <h3>Excluir comodato?</h3>
            <p class="cmd-rev-l"><b>${escapeHtml(g.cliente)}</b> · ${g.itens.map((it) => `${it.quantidade}× ${escapeHtml(nomeEquipamentoExibicao(it.equipamento))}`).join(', ')} · ${escapeHtml(dataBR(g.dataInstalacao))}</p>
            <p class="cmd-rev-l">O registro sai da tela Comodatos. A visita gerada e o anexo no contrato do cliente continuam. Não dá pra desfazer.</p>
            <div class="cmd-modal-acoes">
                <button type="button" class="secondary-button" data-x>Cancelar</button>
                <button type="button" class="primary-button cmd-btn-perigo" data-ok>Excluir</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('[data-x]').addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    overlay.querySelector('[data-ok]').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        setSaving(true, btn, 'Excluindo...');
        const r = await callAPI('excluirComodato', { user: state.currentUser, loteId: g.loteId, cliente: g.cliente }).catch((err) => ({ status: 'error', message: err.message }));
        if (!r || r.status !== 'success') { setSaving(false, btn); showToast((r && r.message) || 'Não foi possível excluir.', true); return; }
        overlay.remove();
        showToast('Comodato excluído.');
        renderComodatosAdminPage();
    });
}

// Registro "aguardando conferência": admin confirma/corrige o cliente e
// escolhe o contrato (se tiver anexo, ele vai pro contrato escolhido).
function abrirConferirPendencia(g) {
    const contratos = (state.comodatoContratos || []);
    const doCliente = (nome) => contratos.filter((c) => normCli(c.cliente) === normCli(nome));
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card newag-modal" style="max-width:440px">
            <div class="newag-modal-header">
                <span class="newag-modal-header-icon" aria-hidden="true">🔎</span>
                <h3>Conferir comodato</h3>
                <button type="button" class="newag-modal-close" data-x aria-label="Fechar">✕</button>
            </div>
            <div class="newag-modal-body">
                <p class="cmd-pend-motivo" style="margin-top:0">${escapeHtml(g.pendencia)}</p>
                <div class="form-group">
                    <label for="cf-cliente">Cliente</label>
                    <div class="searchable-select">
                        <input type="text" id="cf-cliente" value="${escapeHtml(g.cliente)}" autocomplete="off">
                        <div class="searchable-select-menu" id="cf-cliente-menu"></div>
                    </div>
                </div>
                <div class="form-group">
                    <label for="cf-contrato">Contrato${g.anexoUrl ? ' (o anexo vai pra ele)' : ''}</label>
                    <select id="cf-contrato"></select>
                </div>
                ${g.anexoUrl ? `<button type="button" class="cmd-anexo" data-abrir-url="${escapeHtml(g.anexoUrl)}">📎 ${escapeHtml(g.anexoNome || 'Documento')}</button>` : ''}
                <p class="helper-text" style="text-align:left;margin:0.6rem 0 0">Nenhum contrato é criado aqui. Sem contrato, dá pra confirmar só o cliente.</p>
                <div class="form-actions full-width" style="display:flex;gap:0.5rem;margin-top:0.8rem">
                    <button type="button" class="secondary-button" data-x>Cancelar</button>
                    <button type="button" class="primary-button" id="cf-ok">Confirmar conferência</button>
                </div>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    overlay.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', () => overlay.remove()));
    overlay.querySelector('[data-abrir-url]')?.addEventListener('click', (e) => window.open(e.currentTarget.dataset.abrirUrl, '_blank', 'noopener'));
    const sel = overlay.querySelector('#cf-contrato');
    const inp = overlay.querySelector('#cf-cliente');
    const preencherContratos = () => {
        const cts = doCliente(inp.value);
        sel.innerHTML = `<option value="">${cts.length ? 'Não anexar a contrato agora' : 'Cliente sem contrato'}</option>` + cts.map((c) => `<option value="${escapeHtml(c.id)}"${cts.length === 1 ? ' selected' : ''}>${escapeHtml([c.cliente, c.unidade, c.fim ? 'fim ' + c.fim : ''].filter(Boolean).join(' · '))}</option>`).join('');
    };
    preencherContratos();
    ensureFormData().then((fd) => {
        initializeSearchableInput({ input: inp, menu: overlay.querySelector('#cf-cliente-menu'), items: ((fd && fd.data && fd.data.clientes) || []).map((c) => clienteSearchItem(c)), allowFreeText: true, onSelect: (v) => { inp.value = v; preencherContratos(); } });
    }).catch(() => {});
    inp.addEventListener('change', preencherContratos);
    overlay.querySelector('#cf-ok').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        setSaving(true, btn, 'Salvando...');
        const r = await callAPI('resolverComodatoPendente', { user: state.currentUser, loteId: g.loteId, cliente: g.cliente, novoCliente: inp.value.trim(), contratoId: sel.value }).catch((err) => ({ status: 'error', message: err.message }));
        if (!r || r.status !== 'success') { setSaving(false, btn); showToast((r && r.message) || 'Não foi possível salvar.', true); return; }
        overlay.remove();
        showToast(r.anexou ? 'Conferido e anexado ao contrato.' : 'Conferido.');
        renderComodatosAdminPage();
    });
}

function showObservacaoPopup(g) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card newag-modal" style="max-width:360px">
            <div class="newag-modal-header">
                <span class="newag-modal-header-icon" aria-hidden="true">🗒️</span>
                <h3>Observação</h3>
                <button type="button" class="newag-modal-close" id="com-obs-close" aria-label="Fechar">✕</button>
            </div>
            <div class="newag-modal-body">
                <p class="helper-text" style="text-align:left;margin:0 0 0.6rem;font-weight:600">${escapeHtml(g.cliente)}</p>
                <p class="helper-text" style="text-align:left;margin:0;white-space:pre-wrap">${escapeHtml(g.observacao)}</p>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('#com-obs-close').addEventListener('click', () => overlay.remove());
}

async function marcarRetirado(btn, grupos) {
    const key = btn.dataset.retirarGrupo;
    const g = grupos.find((x) => x.key === key);
    if (!g) return;
    if (!confirm(`Marcar todo o equipamento de "${g.cliente}" como retirado?`)) return;
    setSaving(true, btn, 'Marcando...');
    try {
        const res = await callAPI('marcarComodatoRetirado', { user: state.currentUser, ids: g.itens.map((it) => it.id) });
        setSaving(false, btn);
        if (res.status !== 'success') { showToast(res.message || 'Erro.', true); return; }
        showToast('Marcado como retirado.');
        renderComodatosAdminPage();
    } catch (e) {
        setSaving(false, btn);
        showToast(e.message || 'Erro.', true);
    }
}

function abrirModalContrato(g) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card newag-modal" style="max-width:420px">
            <div class="newag-modal-header">
                <span class="newag-modal-header-icon" aria-hidden="true">📄</span>
                <h3>Gerar contrato</h3>
                <button type="button" class="newag-modal-close" id="com-contrato-close" aria-label="Fechar">✕</button>
            </div>
            <div class="newag-modal-body">
                <p class="helper-text" style="text-align:left;margin:0 0 0.6rem;font-weight:600">${escapeHtml(g.cliente)}</p>
                <div class="form-row-pair">
                    <div class="form-group">
                        <label for="ct-empresa">Empresa</label>
                        <select id="ct-empresa">
                            <option value="hygicare">Hygicare</option>
                            <option value="quest">Quest Clean</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label for="ct-modelo">Modelo</label>
                        <select id="ct-modelo">
                            <option value="elaborado">Contrato completo</option>
                            <option value="simples">Recibo simples</option>
                        </select>
                    </div>
                </div>
                <div class="form-group">
                    <label for="ct-assinatura">Assinatura</label>
                    <select id="ct-assinatura">
                        <option value="externa">Fora do app (impresso/assinado depois)</option>
                        <option value="app">Dentro do app</option>
                    </select>
                </div>
                <p class="section-label" style="margin:0.6rem 0 0.3rem">Dados do cliente (pro contrato)</p>
                <div class="form-group"><label for="ct-cnpj">CNPJ</label><input type="text" id="ct-cnpj" placeholder="00.000.000/0000-00"></div>
                <div class="form-group"><label for="ct-endereco">Endereço</label><input type="text" id="ct-endereco" placeholder="Rua, número"></div>
                <div class="form-row-pair">
                    <div class="form-group"><label for="ct-bairro">Bairro</label><input type="text" id="ct-bairro"></div>
                    <div class="form-group"><label for="ct-cidade">Cidade</label><input type="text" id="ct-cidade" value="${escapeHtml(g.cidade || '')}"></div>
                </div>
                <div class="form-row-pair">
                    <div class="form-group"><label for="ct-estado">Estado</label><input type="text" id="ct-estado"></div>
                    <div class="form-group"><label for="ct-cep">CEP</label><input type="text" id="ct-cep"></div>
                </div>
                <p class="cmd-confirma-gerar">Confirme: vai ser gerado um arquivo de contrato/recibo para <b>${escapeHtml(g.cliente)}</b> (${g.itens.map((it) => `${it.quantidade}× ${escapeHtml(nomeEquipamentoExibicao(it.equipamento))}`).join(', ')}).</p>
                <div id="ct-result" hidden style="margin:0.5rem 0"></div>
                <div class="form-actions full-width" style="display:flex;gap:0.5rem">
                    <button type="button" class="secondary-button" id="ct-cancel">Fechar</button>
                    <button type="button" class="primary-button" id="ct-gerar">Confirmar e gerar</button>
                </div>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('#com-contrato-close').addEventListener('click', () => overlay.remove());
    overlay.querySelector('#ct-cancel').addEventListener('click', () => overlay.remove());
    overlay.querySelector('#ct-gerar').addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        setSaving(true, btn, 'Gerando...');
        try {
            const res = await callAPI('gerarContratoComodato', {
                user: state.currentUser, loteId: g.loteId, cliente: g.cliente,
                empresa: overlay.querySelector('#ct-empresa').value,
                modelo: overlay.querySelector('#ct-modelo').value,
                assinatura: overlay.querySelector('#ct-assinatura').value,
                clienteOverrides: {
                    cnpj: overlay.querySelector('#ct-cnpj').value.trim(),
                    endereco: overlay.querySelector('#ct-endereco').value.trim(),
                    bairro: overlay.querySelector('#ct-bairro').value.trim(),
                    cidade: overlay.querySelector('#ct-cidade').value.trim(),
                    estado: overlay.querySelector('#ct-estado').value.trim(),
                    cep: overlay.querySelector('#ct-cep').value.trim()
                }
            });
            setSaving(false, btn);
            if (res.status !== 'success') { showToast(res.message || 'Erro ao gerar.', true); return; }
            const result = overlay.querySelector('#ct-result');
            result.hidden = false;
            result.innerHTML = `<a class="primary-button" href="${escapeHtml(res.url)}" target="_blank" rel="noopener" style="display:block;text-align:center;text-decoration:none">Abrir contrato gerado →</a>`;
            showToast('Contrato gerado!');
            renderComodatosAdminPage();
        } catch (e) {
            setSaving(false, btn);
            showToast(e.message || 'Erro ao gerar.', true);
        }
    });
}

// ── Tela do Kadu: conferência periódica ─────────────────────────────────
export async function renderComodatoConferenciaPage() {
    const _navOk = navegacaoAtiva();
    ensureStyles('comodatos');
    const mainContent = document.getElementById('main-content');
    mainContent.innerHTML = loadingState('🔍', 'Carregando a conferência...');

    const res = await callAPI('getComodatos', { user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
    if (!_navOk()) return;
    if (res.status !== 'success') {
        mainContent.innerHTML = `<p class="error-message">${escapeHtml(res.message || 'Erro ao carregar.')}</p>`;
        return;
    }
    const minhaConta = String(state.currentUser.name || '').trim().toLowerCase();
    const ativos = (res.comodatos || []).filter((c) => c.status === 'Ativo' && String(c.vendedor || '').trim().toLowerCase() === minhaConta);
    const respostas = new Map();

    function render() {
        mainContent.innerHTML = `
            <div class="page-header">
                <div class="page-header-title-group">
                    <span class="page-header-icon" style="background:${TILE_CORES.comodatos}" aria-hidden="true">${fieldIconSvg('search')}</span>
                    <div>
                        <h2>Conferência de Comodato</h2>
                        <p class="page-subtitle">Esse equipamento ainda está com o cliente?</p>
                    </div>
                </div>
            </div>
            ${ativos.length === 0 ? `
                <div class="empty-state"><span class="empty-state-icon">🔧</span><p>Nenhum comodato ativo no seu nome.</p></div>
            ` : `
                <div id="conf-lista">
                    ${ativos.map((c) => `
                        <div class="card comodato-conf-card" data-conf-id="${escapeHtml(c.id)}">
                            <span class="item-name">${escapeHtml(c.cliente)}</span>
                            <span class="item-meta">${escapeHtml(c.equipamento)} ×${c.quantidade}</span>
                            <div class="comodato-conf-actions">
                                <button type="button" class="comodato-conf-btn ${respostas.get(c.id) === 'confirmado' ? 'is-active-ok' : ''}" data-status="confirmado">${fieldIconSvg('check')} Ainda está lá</button>
                                <button type="button" class="comodato-conf-btn ${respostas.get(c.id) === 'nao_encontrado' ? 'is-active-no' : ''}" data-status="nao_encontrado">${fieldIconSvg('xCircle')} Não está mais</button>
                            </div>
                        </div>`).join('')}
                </div>
                <div class="form-actions">
                    <button type="button" class="primary-button" id="conf-enviar" style="width:100%">Enviar respostas</button>
                </div>
            `}
        `;
        mainContent.querySelectorAll('.comodato-conf-card').forEach((card) => {
            const id = card.dataset.confId;
            card.querySelectorAll('.comodato-conf-btn').forEach((btn) => btn.addEventListener('click', () => {
                respostas.set(id, btn.dataset.status);
                render();
            }));
        });
        document.getElementById('conf-enviar')?.addEventListener('click', (e) => enviarConferencia(e.currentTarget));
    }

    async function enviarConferencia(btn) {
        const lista = Array.from(respostas.entries()).map(([id, status]) => ({ id, status }));
        if (!lista.length) { showToast('Responda pelo menos um item.', true); return; }
        setSaving(true, btn, 'Enviando...');
        try {
            const r = await callAPI('registrarConferenciaComodato', { user: state.currentUser, respostas: lista });
            setSaving(false, btn);
            if (r.status !== 'success') { showToast(r.message || 'Erro.', true); return; }
            showToast('Obrigado! Conferência registrada.');
            navigateTo('dashboard');
        } catch (e) {
            setSaving(false, btn);
            showToast(e.message || 'Erro.', true);
        }
    }

    render();
}
