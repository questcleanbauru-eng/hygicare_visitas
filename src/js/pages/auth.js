import { tremer } from '../utils/efeitos.js';
import { state, navigateTo, peekCampanhaId, peekCampanhaNome, goAfterLogin } from '../app.js';
import { callAPI, persistUser } from '../api.js';
import { escapeHtml, titleCase } from '../utils/format.js';
import { setSaving, showToast } from '../utils/dom.js';
import { isPinSupported, getPinEmail, setPinEmail, clearPinEmail } from '../utils/pin.js';

// Login unificado em PIN — a tela só mostra e-mail/senha se o usuário pedir
// explicitamente ("Ainda não tem PIN?"), pra quem ainda não tem um
// cadastrado. Fica "grudado" entre re-renders (erro de PIN, etc).
let _loginModeOverride = null;
// No login por PIN, o identificador pode ser e-mail ou nome — só faz
// sentido pro PIN (a senha continua exigindo e-mail, mais seguro).
let _pinIdentifierMode = 'email';
// Evita reaplicar o default de "nome" (abaixo) a cada re-render de um
// link de campanha — só na primeira vez, senão desfaz o toggle manual do
// usuário ("Prefere entrar com o e-mail?") a cada erro de PIN.
let _pinIdentifierDefaultedForCampanha = false;
// Link de campanha já vem com o login do vendedor (?n=) — a tela mostra só
// o PIN nesse caso. "Não é você?" desativa isso e volta pro formulário
// normal, ficando assim até a página recarregar.
let _campanhaPrefillDismissed = false;

// Marca d'água do droplet Hygicare — compartilhada entre o painel de marca
// (desktop) e o topo da tela no mobile.
function hygicareDropletSvg(size) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 32 32" fill="none">
        <path d="M16 3C16 3 6 15 6 22C6 27.5 10.6 31 16 31C21.4 31 26 27.5 26 22C26 15 16 3 16 3Z" fill="white"/>
        <ellipse cx="12.3" cy="17.5" rx="2.6" ry="4.2" fill="#8FD0F2" opacity=".85" transform="rotate(-25 12.3 17.5)"/>
    </svg>`;
}

function loginModuleRowHtml(iconPath, title, desc) {
    return `
        <li class="login-module">
            <span class="login-module-icon">${iconPath}</span>
            <span>
                <strong class="login-module-title">${title}</strong>
                <small class="login-module-desc">${desc}</small>
            </span>
        </li>`;
}

// Coluna de marca compartilhada entre a tela de login e a de PIN.
function loginBrandHtml() {
    return `
        <div class="login-brand" aria-hidden="true">
            <svg class="login-brand-deco" width="360" height="230" viewBox="0 0 260 180" fill="none">
                <path d="M10 150 C 60 170, 90 90, 140 100 S 220 40, 245 20" stroke="white" stroke-width="2" stroke-dasharray="2 10" stroke-linecap="round"/>
                <circle cx="10" cy="150" r="5" fill="white"/>
                <circle cx="140" cy="100" r="5" fill="white"/>
                <circle cx="245" cy="20" r="7" fill="white"/>
            </svg>
            <div class="login-brand-inner">
                <div class="login-brand-logo">
                    ${hygicareDropletSvg(40)}
                    <div>
                        <span class="login-brand-name">Hygicare</span>
                        <span class="login-brand-subname">App de Visitas</span>
                    </div>
                </div>
                <h2 class="login-brand-tagline">Visitas, propostas e comodatos — tudo num só lugar, direto do celular.</h2>
                <ul class="login-modules">
                    ${loginModuleRowHtml('<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z"/><circle cx="12" cy="9" r="2.5"/></svg>', 'Visitas em campo', 'Rota do dia e check-in no cliente')}
                    ${loginModuleRowHtml('<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4h18l-7 9v6l-4 2v-8z"/></svg>', 'Funil de vendas', 'Do primeiro contato até o fechamento')}
                    ${loginModuleRowHtml('<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6"/></svg>', 'Comodato de equipamentos', 'Registro e contrato em poucos cliques')}
                </ul>
            </div>
            <div class="login-brand-foot-wrap">
                <span class="login-brand-foot-divider"></span>
                <p class="login-brand-foot">Hygicare · Gestão comercial</p>
            </div>
        </div>`;
}

// opts.abertura: mostra a abertura de novo (ao sair da conta) — sem isso
// ela só roda na primeira vez que o app abre.
export function renderLoginPage(opts = {}) {
    if (opts && opts.abertura) _aberturaMostrada = false;
    // Ensure header and nav are hidden — called both via navigateTo and directly on first load
    const _h = document.querySelector('header');
    const _n = document.getElementById('bottom-nav');
    if (_h) _h.style.display = 'none';
    if (_n) _n.style.display = 'none';

    // Recria o #main-content: se caímos aqui por sessão expirada no meio de um
    // carregamento, o .catch da busca em andamento (dashboard, listas…) ainda
    // vai rodar — a maioria dos callers só re-renderiza se
    // document.getElementById('main-content') for o mesmo nó que capturaram.
    // Trocando o nó, essas guardas falham e ninguém escreve um "erro" por
    // cima da tela de login.
    let mainContent = document.getElementById('main-content');
    if (mainContent) {
        const fresh = mainContent.cloneNode(false);
        mainContent.replaceWith(fresh);
        mainContent = fresh;
    }
    mainContent.style.cssText = 'max-width:none;margin:0;padding:0;overflow:hidden;';

    const pinAvailable = isPinSupported();
    // PIN segue como padrão geral. Uma URL dedicada pode abrir e-mail/senha
    // (ex.: rotina com cofre de senhas), sem mudar o padrão dos demais usuários.
    const requestedMode = new URLSearchParams(window.location.search).get('login');
    const defaultMode = ['email', 'password'].includes(requestedMode)
        ? 'password'
        : (pinAvailable ? 'pin' : 'password');
    const mode = _loginModeOverride || defaultMode;
    // Veio de um link de campanha (mandado pra um vendedor preencher) — a
    // mensagem (WhatsApp/link) instrui "login: seu nome", então a tela já
    // abre pedindo o nome em vez do e-mail pra bater com a instrução.
    if (mode === 'pin' && !!peekCampanhaId() && !_pinIdentifierDefaultedForCampanha) {
        _pinIdentifierMode = 'nome';
        _pinIdentifierDefaultedForCampanha = true;
    }
    // Link de campanha mais novo já vem com o próprio nome de login (?n=) —
    // nesse caso nem precisa perguntar quem é, só o PIN.
    const campanhaNome = (mode === 'pin' && !!peekCampanhaId() && !_campanhaPrefillDismissed) ? peekCampanhaNome() : '';

    mainContent.innerHTML = `
        <div class="login-split">
            ${loginBrandHtml()}
            <div class="login-form-col">
                <div class="login-mobile-logo">
                    ${hygicareDropletSvg(52)}
                    <span class="lml-name">Hygicare</span>
                    <span class="lml-tag">App de Visitas</span>
                </div>
                <div class="login-form-card">
                    <div id="login-mode-body">${mode === 'pin' ? pinLoginFormHtml(campanhaNome) : passwordLoginFormHtml()}</div>
                    <p class="login-forgot-row">
                        ${mode === 'pin'
                            ? '<button type="button" class="login-forgot-link" id="login-use-password">Ainda não tem PIN? Entrar com e-mail e senha</button>'
                            : (pinAvailable ? '<button type="button" class="login-forgot-link" id="login-use-pin">Prefere entrar com PIN?</button>' : '')}
                    </p>
                    <p class="login-help">Problemas para entrar? Fale com o administrador.</p>
                </div>
            </div>
        </div>
    `;

    document.getElementById('login-use-password')?.addEventListener('click', () => {
        _loginModeOverride = 'password';
        renderLoginPage();
    });
    document.getElementById('login-use-pin')?.addEventListener('click', () => {
        _loginModeOverride = 'pin';
        renderLoginPage();
    });

    if (mode === 'pin') { wirePinLoginForm(); }
    else { wirePasswordLoginForm(); }

    mostrarAberturaLogin(mainContent);
}

// Abertura da tela de login: as duas metades da gota da Hygicare entram
// girando e se juntam, o nome aparece letra por letra ao lado, e faixas
// de "água" em tons de azul varrem a tela em diagonal revelando a tela de
// entrar — a gota já termina no lugar do logo. Só na primeira vez que o
// app abre (não ao trocar PIN ↔ senha nem depois de sair) e some com um
// toque.
let _aberturaMostrada = false;
const GOTA_D = 'M16 3C16 3 6 15 6 22C6 27.5 10.6 31 16 31C21.4 31 26 27.5 26 22C26 15 16 3 16 3Z';
function mostrarAberturaLogin(root) {
    if (_aberturaMostrada) return;
    _aberturaMostrada = true;
    // Decisão do Bruno (20/12): efeito completo pra todos, mesmo com
    // "Reduzir movimento" ligado no aparelho.
    const calmo = false;
    const intro = document.createElement('div');
    intro.className = 'login-abertura' + (calmo ? ' ab-calmo' : '');
    intro.setAttribute('aria-hidden', 'true');
    intro.innerHTML = `
        <div class="ab-fundo"></div>
        <span class="ab-faixa ab-faixa-1"></span><span class="ab-faixa ab-faixa-2"></span><span class="ab-faixa ab-faixa-3"></span>
        <div class="ab-grupo">
            <svg class="ab-gota" width="56" height="56" viewBox="0 0 32 32" fill="none">
                <path class="ab-metade ab-esq" d="M16 3C16 3 6 15 6 22C6 27.5 10.6 31 16 31L16 3Z" fill="white"/>
                <path class="ab-metade ab-dir" d="M16 3C16 3 26 15 26 22C26 27.5 21.4 31 16 31L16 3Z" fill="#EAF6FD"/>
                <ellipse class="ab-reflexo" cx="12.3" cy="17.5" rx="2.6" ry="4.2" fill="#8FD0F2" opacity=".85" transform="rotate(-25 12.3 17.5)"/>
            </svg>
            <span class="ab-nome">${'Hygicare'.split('').map((c, i) => `<span style="animation-delay:${(0.95 + i * 0.045).toFixed(3)}s">${c}</span>`).join('')}</span>
        </div>`;
    document.body.appendChild(intro);
    root.classList.add('login-entrando');
    let fim = false;
    const terminar = () => {
        if (fim) return; fim = true;
        // A gota viaja até o logo da tela de entrar (celular) enquanto as
        // faixas varrem a tela; o nome ao lado some (o de baixo do logo
        // aparece no lugar).
        const alvo = root.querySelector('.login-mobile-logo svg');
        const gota = intro.querySelector('.ab-gota');
        const ra = alvo && alvo.getBoundingClientRect();
        const rg = gota && gota.getBoundingClientRect();
        const grupo = intro.querySelector('.ab-grupo');
        if (ra && rg && ra.width > 0 && !calmo) {
            const rgr = grupo.getBoundingClientRect();
            grupo.style.transformOrigin = `${rg.left + rg.width / 2 - rgr.left}px ${rg.top + rg.height / 2 - rgr.top}px`;
            grupo.style.transform = `translate(${(ra.left + ra.width / 2) - (rg.left + rg.width / 2)}px, ${(ra.top + ra.height / 2) - (rg.top + rg.height / 2)}px) scale(${ra.width / rg.width})`;
        }
        intro.classList.add('is-varrendo');
        // Faixas cobrem a tela (~0,6s): o fundo da abertura sai por baixo
        // delas, e quando elas passam a tela de entrar já está ali.
        setTimeout(() => { intro.classList.add('is-revelando'); root.classList.add('login-entrou'); }, calmo ? 0 : 560);
        setTimeout(() => { intro.remove(); root.classList.remove('login-entrando', 'login-entrou'); }, calmo ? 500 : 1300);
    };
    intro.addEventListener('click', terminar);
    setTimeout(terminar, calmo ? 900 : 1650);
}

function passwordLoginFormHtml() {
    const prefillEmail = new URLSearchParams(window.location.search).get('email') || '';
    return `
        <h1 class="login-heading">Bem-vindo de volta</h1>
        <p class="login-subheading">Entre com sua conta</p>
        <form id="login-form" novalidate>
            <div class="login-field">
                <span class="login-field-icon">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,12 2,6"/></svg>
                </span>
                <input type="email" id="login-email" autocomplete="email" required placeholder=" " value="${escapeHtml(prefillEmail)}">
                <label for="login-email" class="login-field-label">E-mail</label>
            </div>
            <div class="login-field">
                <span class="login-field-icon">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                </span>
                <input type="password" id="login-password" autocomplete="current-password" required placeholder=" ">
                <label for="login-password" class="login-field-label">Senha</label>
                <button type="button" class="login-eye-btn" id="login-eye" aria-label="Mostrar senha" tabindex="-1">
                    <svg id="eye-show" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                    <svg id="eye-hide" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" style="display:none"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
                </button>
            </div>
            <div id="login-error-box" style="display:none" class="login-error-msg" role="alert">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
                <span id="login-error-text"></span>
            </div>
            <div class="login-forgot-row">
                <button type="button" class="login-forgot-link" id="forgot-password">Esqueci minha senha</button>
            </div>
            <button type="submit" id="login-button" class="login-submit-btn">
                <span id="login-btn-label">Entrar</span>
                <span id="login-btn-spinner" class="login-spinner" style="display:none"></span>
            </button>
        </form>`;
}

function wirePasswordLoginForm() {
    const passInput = document.getElementById('login-password');
    document.getElementById('login-eye').addEventListener('click', () => {
        const show = passInput.type === 'password';
        passInput.type = show ? 'text' : 'password';
        document.getElementById('eye-show').style.display = show ? 'none' : '';
        document.getElementById('eye-hide').style.display = show ? '' : 'none';
    });

    [document.getElementById('login-email'), passInput].forEach((el) => {
        el.addEventListener('focus', () => {
            setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'center' }), 300);
        });
    });

    document.getElementById('login-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const btn = document.getElementById('login-button');
        const label = document.getElementById('login-btn-label');
        const spinner = document.getElementById('login-btn-spinner');
        const errorBox = document.getElementById('login-error-box');
        const errorText = document.getElementById('login-error-text');

        btn.disabled = true;
        label.style.display = 'none';
        spinner.style.display = '';
        errorBox.style.display = 'none';

        const emailValue = document.getElementById('login-email').value.trim();
        const passwordValue = passInput.value;
        try {
            const result = await callAPI('login', { email: emailValue, password: passwordValue });
            if (result.status === 'success') {
                if (String(result.userData.profile || '').trim().toLowerCase() !== 'admin') {
                    const manut = await callAPI('getManutencao', {}).catch(() => null);
                    if (manut?.ativa) {
                        errorText.textContent = manut.mensagem || 'Sistema em manutenção. Voltamos em breve.';
                        errorBox.style.display = 'flex';
            tremer(document.getElementById('login-password')?.closest('.login-field') || errorBox);
                        btn.disabled = false;
                        label.style.display = '';
                        spinner.style.display = 'none';
                        return;
                    }
                }
                state.currentUser = { ...result.userData, accessToken: result.accessToken };
                persistUser(state.currentUser);
                const acctEmail = result.userData.email || emailValue;
                if (result.hasPin) {
                    // A conta já tem PIN (criado em outro aparelho) — só
                    // registra neste pra próxima vez já abrir no teclado de PIN.
                    if (isPinSupported()) setPinEmail(acctEmail);
                } else {
                    await maybeOfferPinSetup(acctEmail);
                }
                await animarEntrada(result.userData, goAfterLogin);
                return;
            }
            errorText.textContent = result.message || 'Credenciais inválidas.';
            errorBox.style.display = 'flex';
            tremer(document.getElementById('login-password')?.closest('.login-field') || errorBox);
        } catch (error) {
            errorText.textContent = 'Não foi possível conectar ao servidor.';
            errorBox.style.display = 'flex';
            tremer(document.getElementById('login-password')?.closest('.login-field') || errorBox);
        }

        btn.disabled = false;
        label.style.display = '';
        spinner.style.display = 'none';
    });

    document.getElementById('forgot-password').addEventListener('click', () => navigateTo('forgot-password'));
}

const _WEAK_PINS = new Set(['0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999', '1234', '2345', '3456', '4567', '5678', '6789', '0123', '4321', '9876', '1212', '1010']);

// Liga 4 caixinhas de 1 dígito: digitou → pula pra próxima; backspace vazio
// → volta; colar preenche tudo. onComplete dispara quando as 4 têm dígito.
function wirePinBoxes(container, onComplete) {
    const boxes = Array.from(container.querySelectorAll('.pin-box'));
    const value = () => boxes.map((b) => b.value).join('');
    const clear = () => { boxes.forEach((b) => { b.value = ''; }); boxes[0].focus(); };
    boxes.forEach((box, i) => {
        box.addEventListener('input', () => {
            box.value = box.value.replace(/\D/g, '').slice(-1);
            if (box.value && i < boxes.length - 1) boxes[i + 1].focus();
            if (value().length === boxes.length) onComplete(value());
        });
        box.addEventListener('keydown', (e) => {
            if (e.key === 'Backspace' && !box.value && i > 0) { boxes[i - 1].focus(); boxes[i - 1].value = ''; e.preventDefault(); }
            if (e.key === 'ArrowLeft' && i > 0) boxes[i - 1].focus();
            if (e.key === 'ArrowRight' && i < boxes.length - 1) boxes[i + 1].focus();
        });
        box.addEventListener('paste', (e) => {
            e.preventDefault();
            const digits = (e.clipboardData || window.clipboardData).getData('text').replace(/\D/g, '').slice(0, boxes.length);
            if (!digits) return;
            boxes.forEach((b, k) => { b.value = digits[k] || ''; });
            (boxes[digits.length] || boxes[boxes.length - 1]).focus();
            if (digits.length === boxes.length) onComplete(digits);
        });
    });
    return { value, clear, focus: () => boxes[0].focus() };
}

function pinLoginFormHtml(prefillNome) {
    const savedEmail = getPinEmail();
    const byNome = _pinIdentifierMode === 'nome';
    const pinBoxesHtml = `<div class="pin-boxes" id="pin-boxes">
            ${[0, 1, 2, 3].map(() => '<input type="password" class="pin-box" inputmode="numeric" autocomplete="off" maxlength="1" pattern="[0-9]*" aria-label="Dígito do PIN">').join('')}
        </div>`;
    const errorBoxHtml = `<div id="pin-error-box" class="login-error-msg" style="display:none" role="alert">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
            <span id="pin-error-text"></span>
        </div>`;
    const submitBtnHtml = `<button type="submit" id="pin-button" class="login-submit-btn">
            <span id="pin-btn-label">Entrar</span>
            <span id="pin-btn-spinner" class="login-spinner" style="display:none"></span>
        </button>`;

    // Link de campanha já trouxe o login do vendedor — pula direto pro PIN,
    // sem pedir nome/e-mail de novo. "Não é você?" é a saída pra quem abriu
    // o link errado ou está com outra conta.
    if (prefillNome) {
        const primeiroNome = prefillNome.trim().split(' ')[0] || prefillNome;
        return `
        <div class="pin-lock-badge" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
        </div>
        <h1 class="login-heading">Olá, ${escapeHtml(titleCase(primeiroNome))}!</h1>
        <p class="login-subheading">Informe seu PIN de 4 dígitos pra continuar</p>
        <form id="pin-form" novalidate>
            <input type="hidden" id="pin-identifier" value="${escapeHtml(prefillNome)}">
            ${pinBoxesHtml}
            ${errorBoxHtml}
            ${submitBtnHtml}
        </form>
        <p class="login-forgot-row" style="margin:0.6rem 0 0">
            <button type="button" class="login-forgot-link" id="pin-campanha-notyou">Não é você? Entrar com outro usuário</button>
        </p>`;
    }

    return `
        <div class="pin-lock-badge" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
        </div>
        <h1 class="login-heading">Entrar com PIN</h1>
        <p class="login-subheading">Use o PIN de 4 dígitos da sua conta</p>
        <form id="pin-form" novalidate>
            <div class="login-field">
                <span class="login-field-icon">
                    ${byNome
                        ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>'
                        : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,12 2,6"/></svg>'}
                </span>
                ${byNome
                    ? `<input type="text" id="pin-identifier" autocomplete="name" required placeholder=" ">`
                    : `<input type="email" id="pin-identifier" autocomplete="email" required placeholder=" " value="${escapeHtml(savedEmail)}">`}
                <label for="pin-identifier" class="login-field-label">${byNome ? 'Nome' : 'E-mail'}</label>
            </div>
            <p class="login-forgot-row" style="margin:-0.35rem 0 0.6rem">
                <button type="button" class="login-forgot-link" id="pin-identifier-toggle">${byNome ? 'Prefere entrar com o e-mail?' : 'Prefere entrar com o nome?'}</button>
            </p>
            ${pinBoxesHtml}
            ${errorBoxHtml}
            ${submitBtnHtml}
        </form>`;
}

function wirePinLoginForm() {
    const identifierInput = document.getElementById('pin-identifier');
    const btn = document.getElementById('pin-button');
    const label = document.getElementById('pin-btn-label');
    const spinner = document.getElementById('pin-btn-spinner');
    const errBox = document.getElementById('pin-error-box');
    const errText = document.getElementById('pin-error-text');
    const setBusy = (busy) => {
        btn.disabled = busy;
        label.style.display = busy ? 'none' : '';
        spinner.style.display = busy ? '' : 'none';
    };
    const showErr = (msg) => { errText.textContent = msg; errBox.style.display = 'flex'; tremer(document.getElementById('pin-boxes')); };

    document.getElementById('pin-identifier-toggle')?.addEventListener('click', () => {
        _pinIdentifierMode = _pinIdentifierMode === 'nome' ? 'email' : 'nome';
        document.getElementById('login-mode-body').innerHTML = pinLoginFormHtml();
        wirePinLoginForm();
    });
    document.getElementById('pin-campanha-notyou')?.addEventListener('click', () => {
        _campanhaPrefillDismissed = true;
        document.getElementById('login-mode-body').innerHTML = pinLoginFormHtml();
        wirePinLoginForm();
    });

    let submitting = false;
    const boxes = wirePinBoxes(document.getElementById('pin-boxes'), () => {
        if (!submitting) document.getElementById('pin-form').requestSubmit();
    });
    document.getElementById('pin-boxes').addEventListener('input', () => { errBox.style.display = 'none'; });
    setTimeout(() => (identifierInput.value.trim() ? boxes.focus() : identifierInput.focus()), 60);

    document.getElementById('pin-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        if (submitting) return;
        const identifier = identifierInput.value.trim();
        // Decide pelo conteúdo, não pelo modo da tela: tem "@" é e-mail,
        // senão é nome de login — quem digita "bruno" no campo de e-mail
        // não pode cair em "nenhum PIN cadastrado" só por causa da aba.
        const byNome = !identifier.includes('@');
        const pin = boxes.value();
        if (!identifier) { showErr(_pinIdentifierMode === 'nome' ? 'Informe o nome.' : 'Informe o e-mail.'); identifierInput.focus(); return; }
        if (!/^\d{4}$/.test(pin)) { showErr('Digite os 4 dígitos do PIN.'); return; }
        submitting = true;
        setBusy(true);
        errBox.style.display = 'none';

        try {
            const result = await callAPI('loginWithPin', byNome
                ? { nome: identifier, pin }
                : { email: identifier.toLowerCase(), pin });
            if (result.status === 'success') {
                if (String(result.userData.profile || '').trim().toLowerCase() !== 'admin') {
                    const manut = await callAPI('getManutencao', {}).catch(() => null);
                    if (manut?.ativa) {
                        showErr(manut.mensagem || 'Sistema em manutenção. Voltamos em breve.');
                        setBusy(false); submitting = false;
                        return;
                    }
                }
                setPinEmail(result.userData.email || (byNome ? '' : identifier));
                state.currentUser = { ...result.userData, accessToken: result.accessToken };
                persistUser(state.currentUser);
                await animarEntrada(result.userData, goAfterLogin);
                return;
            }
            setBusy(false); submitting = false;
            boxes.clear();
            let msg = result.message || 'Não foi possível entrar com o PIN.';
            if (byNome && /nenhum pin/i.test(msg)) {
                msg = 'Nome de login não encontrado ou sem PIN. Use exatamente o nome que o admin cadastrou (ex.: "bruno"), ou entre com e-mail e senha.';
            }
            showErr(msg);
        } catch (error) {
            setBusy(false); submitting = false;
            showErr('Não foi possível conectar ao servidor.');
        }
    });
}

// Depois de um login completo bem-sucedido: oferece cadastrar um PIN (fica
// no servidor). Resolve sempre (cadastrado ou pulado).
export function maybeOfferPinSetup(email) {
    return new Promise((resolve) => {
        if (!isPinSupported() || !email || (getPinEmail() === String(email).trim().toLowerCase())) { resolve(); return; }
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div class="modal-card">
                <div style="font-size:2rem;margin-bottom:0.5rem">🔒</div>
                <h3>Criar um PIN de acesso rápido?</h3>
                <p>Você passa a entrar com um PIN de 4 dígitos em vez de e-mail e senha toda vez. Dá pra remover depois.</p>
                <div class="form-group full-width" style="text-align:left">
                    <label for="pin-new">PIN (4 dígitos)</label>
                    <input type="password" id="pin-new" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="····">
                </div>
                <div class="form-group full-width" style="text-align:left">
                    <label for="pin-new2">Repita o PIN</label>
                    <input type="password" id="pin-new2" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="····">
                </div>
                <div id="pin-setup-err" class="login-error-msg" style="display:none"><span id="pin-setup-err-text"></span></div>
                <button type="button" id="pin-setup-save" class="primary-button">Salvar PIN</button>
                <button type="button" id="pin-setup-skip" class="secondary-button">Agora não</button>
            </div>
        `;
        document.body.appendChild(overlay);
        const done = () => { overlay.remove(); resolve(); };
        const errText = overlay.querySelector('#pin-setup-err-text');
        const errBox = overlay.querySelector('#pin-setup-err');
        const showErr = (m) => { errText.textContent = m; errBox.style.display = 'flex'; };
        overlay.querySelectorAll('#pin-new, #pin-new2').forEach((el) => {
            el.addEventListener('input', () => {
                el.value = el.value.replace(/\D/g, '').slice(0, 4);
                errBox.style.display = 'none';
            });
        });
        overlay.querySelector('#pin-setup-skip').addEventListener('click', done);
        overlay.querySelector('#pin-setup-save').addEventListener('click', async () => {
            const a = overlay.querySelector('#pin-new').value;
            const b = overlay.querySelector('#pin-new2').value;
            if (!/^\d{4}$/.test(a)) { showErr('O PIN precisa ter 4 dígitos.'); return; }
            if (a !== b) { showErr('Os dois PINs não são iguais.'); return; }
            if (_WEAK_PINS.has(a)) { showErr('Esse PIN é fácil demais. Escolha outro.'); return; }
            const saveBtn = overlay.querySelector('#pin-setup-save');
            setSaving(true, saveBtn, 'Salvando...');
            try {
                const r = await callAPI('setupPin', { pin: a });
                if (r && r.status === 'success') {
                    setPinEmail(email);
                    showToast('PIN criado. Da próxima vez, entre só com o PIN.');
                } else {
                    showToast((r && r.message) || 'Não foi possível salvar o PIN.', true);
                    setSaving(false, saveBtn);
                    return;
                }
            } catch (e) {
                showToast('Não foi possível salvar o PIN.', true);
                setSaving(false, saveBtn);
                return;
            }
            done();
        });
    });
}


export function renderForgotPasswordPage() {
    const _h = document.querySelector('header');
    const _n = document.getElementById('bottom-nav');
    if (_h) _h.style.display = 'none';
    if (_n) _n.style.display = 'none';

    const mainContent = document.getElementById('main-content');
    mainContent.style.cssText = 'max-width:none;margin:0;padding:0;overflow:hidden;';
    mainContent.innerHTML = `
        <div class="login-form-col" style="min-height:100vh">
            <div class="login-mobile-logo">
                <svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#2563EB" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z"/><circle cx="12" cy="9" r="2.5"/></svg>
                <span style="font-size:1.05rem;font-weight:700;color:#1E3A8A;margin-left:0.4rem">App de Visitas</span>
            </div>
            <div class="login-form-card">
                <h1 class="login-heading" style="font-size:1.35rem">Recuperar Senha</h1>
                <p class="login-subheading">Informe seu e-mail cadastrado</p>
                <form id="forgot-form">
                    <div class="form-group">
                        <label for="forgot-email" style="font-size:0.82rem;color:var(--text-muted-strong)">E-mail</label>
                        <input type="email" id="forgot-email" placeholder="seuemail@empresa.com" required>
                    </div>
                    <button type="submit" id="forgot-button" class="login-submit-btn">Solicitar</button>
                    <p id="forgot-message" class="helper-text" style="text-align:center;margin-top:0.75rem"></p>
                </form>
                <button type="button" class="login-forgot-link" id="back-login" style="display:block;text-align:center;margin-top:1rem;width:100%">← Voltar para login</button>
            </div>
        </div>
    `;

    document.getElementById('forgot-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const button = document.getElementById('forgot-button');
        const message = document.getElementById('forgot-message');
        setSaving(true, button, 'Enviando...');
        try {
            const result = await callAPI('forgotPassword', { email: document.getElementById('forgot-email').value });
            message.textContent = result.message || 'Solicitacao registrada.';
        } catch (error) {
            message.textContent = 'Nao foi possivel processar a solicitacao.';
        }
        setSaving(false, button);
    });

    document.getElementById('back-login').addEventListener('click', () => navigateTo('login'));
}


export function showWelcomeSplash(user) {
    return new Promise(function(resolve) {
        const name = (user.name || '').split(' ')[0];
        const initial = name ? name[0].toUpperCase() : '?';
        const splash = document.createElement('div');
        splash.className = 'welcome-splash';
        splash.innerHTML = `
            <div class="welcome-splash-inner">
                <div class="welcome-splash-avatar">${escapeHtml(initial)}</div>
                <h2 class="welcome-splash-title">Bem-vindo, ${escapeHtml(name)}!</h2>
                <p class="welcome-splash-sub">App de Visitas</p>
                <div class="welcome-splash-bar">
                    <div class="welcome-splash-progress"></div>
                </div>
            </div>
        `;
        document.body.appendChild(splash);
        setTimeout(function() {
            splash.style.transition = 'opacity 0.3s ease';
            splash.style.opacity = '0';
            setTimeout(function() { splash.remove(); resolve(); }, 300);
        }, 1200);
    });
}


export async function performLogin(email, password) {
    const errorEl = document.getElementById('error-message');
    errorEl.textContent = '';

    try {
        state._prevLoginAt = localStorage.getItem('lastLoginAt');
        const result = await callAPI('login', { email, password });
        if (result.status === 'success') {
            const prevLogin = localStorage.getItem('lastLoginAt');
            const isFirstToday = !prevLogin || new Date(prevLogin).toDateString() !== new Date().toDateString();
            localStorage.setItem('lastLoginAt', new Date().toISOString());
            state.currentUser = { ...result.userData, accessToken: result.accessToken };
            persistUser(state.currentUser);
            if (isFirstToday) {
                await showWelcomeSplash(result.userData);
            }
            await goAfterLogin();
            return;
        }
        errorEl.textContent = result.message;
    } catch (error) {
        errorEl.textContent = 'Nao foi possivel conectar ao servidor. Verifique sua internet.';
    }
}



// Efeito ao entrar (mesma linguagem da abertura): o cadeado abre e os
// campos ficam verdes, faixas de "água" em tons de azul varrem a tela em
// diagonal e param cobrindo tudo com "Bem-vindo, Nome!"; a tela inicial
// carrega por baixo e as faixas saem na ordem inversa revelando ela. O
// carregamento da tela inicial acontece durante o efeito — não fica mais
// lento do que já era.
export async function animarEntrada(user, ir) {
    // Decisão do Bruno (20/12): efeito completo pra todos, mesmo com
    // "Reduzir movimento" ligado no aparelho.
    const calmo = false;
    const card = document.querySelector('.login-form-card');
    const nome = titleCase(String((user && (user.name || user.nomeVendedor)) || '').trim().split(' ')[0] || '');
    const inicial = nome ? nome[0].toUpperCase() : '✓';
    const badge = card && card.querySelector('.pin-lock-badge');
    if (card) {
        card.classList.add('entrada-ok');
        if (badge) badge.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path class="entrada-alca" d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>';
    }
    const espera = (ms) => new Promise((ok) => setTimeout(ok, ms));
    // Fecha o teclado (no iPhone a barrinha dele ficava por cima do efeito).
    try { document.activeElement && document.activeElement.blur(); } catch (e) { /* nada */ }
    await espera(calmo ? 150 : 420);

    const cortina = document.createElement('div');
    cortina.className = 'entrada-ondas' + (calmo ? ' is-calmo' : '');
    cortina.setAttribute('aria-hidden', 'true');
    cortina.innerHTML = `
        <span class="ab-faixa ab-faixa-1"></span><span class="ab-faixa ab-faixa-2"></span><span class="ab-faixa ab-faixa-3"></span>
        <div class="entrada-conteudo">
            <div class="entrada-avatar">${escapeHtml(inicial)}</div>
            <p class="entrada-ola">${nome ? `Bem-vindo, ${escapeHtml(nome)}!` : 'Bem-vindo!'}</p>
            <p class="entrada-sub">Preparando seu dia…</p>
        </div>`;
    document.body.appendChild(cortina);
    void cortina.offsetWidth;
    cortina.classList.add('is-cobrindo');
    const inicio = Date.now();
    await espera(calmo ? 250 : 560);   // faixas cobriram a tela
    // A tela inicial começa a abrir por baixo, mas o efeito NÃO espera ela
    // terminar de buscar os dados (com a planilha lenta isso levava vários
    // segundos e a pessoa ficava presa no "Bem-vindo"): sai no tempo dele e
    // a tela inicial mostra o próprio "carregando".
    const navegando = Promise.resolve().then(ir).catch(() => { /* a navegação mostra o próprio erro */ });
    const resto = (calmo ? 800 : 1500) - (Date.now() - inicio);
    void navegando;
    if (resto > 0) await espera(resto);
    cortina.classList.add('is-saindo');
    setTimeout(() => cortina.remove(), calmo ? 400 : 750);
}
