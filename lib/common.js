import { getSheetObjects, getHeaders, withCache, sheetExists, getSingleColumnValues } from './sheets.js';

// Técnicos que assinam o Relatório de Manutenção sem ter login no app
// (Admin → Listas → Técnicos, aba "Tecnicos"). Aparecem no topo do campo
// Técnico do relatório, junto dos usuários cadastrados — escolher da lista
// grava sempre a mesma grafia, em vez de cada um digitar o nome de um jeito
// (era assim que "Sergio Marques" e "SERGIO MARQUES JUNIOR" viravam dois
// vendedores no filtro de Visitas, via visita gerada pelo relatório).
// Enquanto a aba não existe, vale a lista padrão abaixo; o primeiro "Salvar
// lista" no Admin cria a aba e daí em diante ela é quem manda (mesmo vazia).
export const TECNICOS_SHEET = 'Tecnicos';
export const TECNICOS_HEADER = 'Tecnico';
const TECNICOS_PADRAO = ['SAULO ROSA', 'OSNIR DE LIMA LAUREANO'];

export async function readTecnicos() {
    try {
        return await withCache('tecnicos_lista', 300, async () => {
            if (!(await sheetExists(TECNICOS_SHEET))) return TECNICOS_PADRAO.slice();
            return (await getSingleColumnValues(TECNICOS_SHEET, TECNICOS_HEADER)).map((s) => String(s).trim()).filter(Boolean);
        });
    } catch (e) {
        // Falha lendo só essa lista não pode derrubar o formulário inteiro.
        return [];
    }
}

// Sync incremental (since/serverNow) só é ativado quando a planilha já tem a
// coluna SyncTimestamp — evita devolver listas vazias por engano em abas
// ainda não migradas.
export async function hasSyncColumn(sheetName) {
    return withCache('hassync_' + sheetName, 600, async () => {
        const headers = await getHeaders(sheetName);
        return headers.indexOf('SyncTimestamp') > -1;
    });
}

// Toggle de config (ConfigEmail, Chave/Valor "true"/"false") pode voltar da
// API do Sheets como "TRUE" (maiúsculo) em vez do "true" que o app grava —
// acontece quando a célula vira um tipo booleano de verdade na planilha
// (ex.: alguém editou a célula direto no Sheets, ou um checkbox), e a
// leitura por padrão (FORMATTED_VALUE) devolve o texto como a planilha
// exibe, não o literal original. Comparação `=== 'true'` sem isso falha
// silenciosamente — o toggle aparece ligado na planilha mas o código nunca
// reconhece como ligado.
export function isConfigOn(value) {
    return String(value ?? '').trim().toLowerCase() === 'true';
}

const TIMEZONE = 'America/Sao_Paulo';

// ── Datas/horas (Brasil) ───────────────────────────────────────────────
// A API REST do Sheets devolve os valores já formatados como exibidos na
// planilha (FORMATTED_VALUE, o default), então datas/horas chegam como
// string "dd/MM/yyyy"/"HH:mm[:ss]" igual ao que o app já espera — sem
// precisar detectar/objeto Date como no Apps Script.

export function formatDate(date) {
    return date.toLocaleDateString('pt-BR', { timeZone: TIMEZONE });
}

export function formatTime(date) {
    return date.toLocaleTimeString('pt-BR', { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit' });
}

export function formatPossibleDate(value) { return value || ''; }
export function formatPossibleTime(value) { return value || ''; }

export function formatDateFromInput(value) {
    if (!value || String(value).indexOf('-') === -1) return value || '';
    const parts = String(value).split('-');
    return [parts[2], parts[1], parts[0]].join('/');
}

export function parseDate(value) {
    if (!value || String(value).indexOf('/') === -1) return null;
    const parts = String(value).split('/');
    const d = new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0]));
    return isNaN(d) ? null : d;
}

export function isDateWithinLastDays(value, days) {
    const date = parseDate(value);
    if (!date) return false;
    return (Date.now() - date.getTime()) <= days * 86400000;
}

export function daysSinceDate(value) {
    const date = parseDate(value);
    if (!date) return 0;
    return Math.floor((Date.now() - date.getTime()) / 86400000);
}

// ── Usuário / permissões ─────────────────────────────────────────────────

export async function verifyUser(user) {
    if (!user || !user.email) throw new Error('Usuario nao autenticado.');
    const email = String(user.email).trim().toLowerCase();
    const rows = await withCache('user_verify_' + email, 300, () => getSheetObjects('Vendedores'));
    const found = rows.find((row) => String(row.EmailLogin || '').trim().toLowerCase() === email);
    if (!found) throw new Error('Usuario nao autenticado.');
    if (String(found.Ativo || '').trim().toLowerCase() === 'nao') {
        throw new Error('Conta desativada. Fale com o administrador.');
    }
    if (user.noExpiry === true && String(found.SessaoSemExpiracao || '').trim().toLowerCase() !== 'sim') {
        throw new Error('Sessao sem expiracao desativada. Entre novamente.');
    }
    return {
        email: found.EmailLogin, name: found.NomeVendedor, profile: found.Perfil, gerencia: found.Gerencia,
        noExpiry: String(found.SessaoSemExpiracao || '').trim().toLowerCase() === 'sim',
        // Overrides individuais (por vendedor) das 3 permissoes que ate aqui so
        // existiam como chave global — vazio = "sem override, usa a config
        // global"; 'Sim'/'Nao' sobrescreve a config global so pra esse usuario.
        permDelete: found.PermDelete || '', permCriarPropostaFunil: found.PermCriarPropostaFunil || '',
        permAcessoRadar: found.PermAcessoRadar || '',
        permVerTodasVisitas: found.PermVerTodasVisitas || '',
        permDespesas: found.PermDespesas || '',
        // Libera o tipo de relatório "Carta de Visita" (Manutenção) pra um
        // vendedor específico — admin/gerente sempre podem, sem precisar de
        // override (ver canUsarRelatorioEspecial).
        permRelatorioEspecial: found.PermRelatorioEspecial || '',
        // Anexar fotos (até 2) na visita — ver canFotosVisita.
        permFotosVisita: found.PermFotosVisita || '',
        // Tela "Lançar várias visitas" — ver canVariasVisitas.
        permVariasVisitas: found.PermVariasVisitas || '',
        // Telas escondidas pra esse usuário (Admin → editar usuário).
        telasBloqueadas: String(found.TelasBloqueadas || '').split(',').map((s) => s.trim()).filter(Boolean)
    };
}

// Resolve uma permissao levando em conta (em ordem): admin sempre pode,
// depois o override individual do usuario (se houver), e por ultimo a
// config global (comportamento de sempre, quando nao ha override).
export function resolvePermission(profile, overrideValue, globalOn) {
    if (String(profile || '').trim().toLowerCase() === 'admin') return true;
    const ov = String(overrideValue || '').trim().toLowerCase();
    if (ov === 'sim') return true;
    if (ov === 'nao' || ov === 'não') return false;
    return !!globalOn;
}

// Perfis "operacionais" que não fazem parte da hierarquia de vendas
// (Admin/Gerente/Vendedor) mas precisam achar/acessar qualquer cliente e o
// que está registrado pra ele — Visitas, Funil, Propostas, Manutenções —
// mesmo sem gerência nem vínculo de vendedor. NÃO dá os poderes de Admin
// (painel Admin, apagar, configurações) — só a mesma visão ampla que
// Admin/Gerente já têm nessas listagens.
export function hasBroadDataAccess(profile) {
    const p = String(profile || '').trim().toLowerCase();
    return p === 'admin' || p === 'tecnico' || p === 'administrativo';
}

// Tipo de relatório "Carta de Visita" (Manutenção) — admin/gerente sempre
// podem usar; vendedor só com o override individual ligado (Admin →
// Usuários → "Carta de Visita"). Sem toggle global de propósito: é pra um
// vendedor específico, não pra habilitar geral depois.
export function canUsarRelatorioEspecial(user) {
    const p = String(user.profile || '').trim().toLowerCase();
    return p === 'admin' || p === 'gerente' || String(user.permRelatorioEspecial || '').trim().toLowerCase() === 'sim';
}

// Fotos na visita (até 2, vão pro Drive) — admin sempre; os demais só com
// o override ligado em Admin → Usuários → "Fotos na visita". Mesmo padrão
// de "Lançar despesas na visita": sem toggle global, é liberado por pessoa.
export function canFotosVisita(user) {
    return String(user.profile || '').trim().toLowerCase() === 'admin'
        || String(user.permFotosVisita || '').trim().toLowerCase() === 'sim';
}

// Tela "Lançar várias visitas" — liberada aos poucos, por pessoa: admin
// sempre; os demais só com o override ligado em Admin → Usuários.
export function canVariasVisitas(user) {
    return String(user.profile || '').trim().toLowerCase() === 'admin'
        || String(user.permVariasVisitas || '').trim().toLowerCase() === 'sim';
}

export async function ensureAdmin(user) {
    const verified = await verifyUser(user);
    if (String(verified.profile || '').trim().toLowerCase() !== 'admin') {
        throw new Error('Acesso restrito ao administrador.');
    }
    return verified;
}

// Deriva o Id de criação a partir da idempotencyKey do cliente (formato
// "temp_<timestamp>", o mesmo tempId usado pro estado otimista) quando
// presente — assim uma retentativa da fila offline gera o MESMO Id da
// tentativa original, permitindo detectar duplicata em vez de criar de novo.
export function resolveCreateId(payload) {
    const match = String((payload && payload.idempotencyKey) || '').match(/(\d{10,})/);
    return match ? Number(match[1]) : Date.now();
}

// Cap de tamanho pra campos de texto livre (Observação/Comentários/etc) —
// bem abaixo do limite de célula do Sheets (50.000 caracteres), pra dar um
// erro amigável em vez do usuário só ver a mensagem crua da API do Sheets
// ao colar um texto gigante.
const MAX_FREE_TEXT_LENGTH = 5000;

export function ensureTextLength(value, fieldLabel) {
    if (value && String(value).length > MAX_FREE_TEXT_LENGTH) {
        throw new Error(`${fieldLabel} muito longo (máximo de ${MAX_FREE_TEXT_LENGTH} caracteres).`);
    }
}

export function canAccessClient(row, user) {
    const profile = String(user.profile || '').trim().toLowerCase();
    if (profile === 'gerente' || hasBroadDataAccess(profile)) return true;

    const sellerName = String(user.name || '').trim().toLowerCase();
    const assignedSellers = String(row.Vendedores || row.Vendedor || '').toLowerCase();
    if (!sellerName || !assignedSellers) return false;

    return assignedSellers.split(/[;,|]/).map((item) => item.trim()).filter(Boolean).includes(sellerName);
}

// Mesma regra de escopo do filterByUser, mas pra uma linha só — usado nos
// handlers de update/delete pra garantir que o usuário só edita/apaga
// registro que já poderia ver em uma listagem (admin: tudo; gerente: só a
// própria gerência, quando a entidade tem esse campo; vendedor: só o
// próprio nome).
export function userOwnsRow(row, user, type) {
    const profile = String(user.profile || '').trim().toLowerCase();
    if (hasBroadDataAccess(profile)) return true;

    const userName = String(user.name || '').trim().toLowerCase();
    const userGer = String(user.gerencia || '').trim().toLowerCase();

    if (type === 'visits') {
        if (profile === 'gerente') {
            return String(row['Gerência'] || row.Gerencia || '').trim().toLowerCase() === userGer;
        }
        return String(row['Vendedor/Gerente'] || '').trim().toLowerCase() === userName;
    }

    if (type === 'funil') {
        if (profile === 'gerente') {
            return String(row.Gerencia || row['Gerência'] || '').trim().toLowerCase() === userGer;
        }
        return String(row.Vendedor || row.vendedor || '').trim().toLowerCase() === userName;
    }

    if (type === 'contratos' || type === 'agendamentos') {
        // Essas duas entidades não têm recorte por gerência — gerente vê tudo.
        if (profile === 'gerente') return true;
        return String(row.Vendedor || row.vendedor || '').trim().toLowerCase() === userName;
    }

    // proposals (e qualquer outro tipo)
    if (profile === 'gerente') {
        return String(row.Gerencia || row['Gerência'] || '').trim().toLowerCase() === userGer;
    }
    return String(row.Vendedor || '').trim().toLowerCase() === userName;
}

// Vendedor de uma gerência pode ser marcado (Admin → editar usuário →
// "Gerência(s) extra") como também visível pros gerentes de outra(s)
// gerência(s) — pedido do Bruno: um vendedor específico (ex.: da Bauru 1)
// aparecer nos relatórios/listas de outro gerente (ex.: SRJP) sem precisar
// mudar a gerência "de verdade" dele, que ainda é quem decide quem
// edita/aprova os registros desse vendedor (ver userOwnsRow — não usa isso,
// de propósito: a liberação aqui é só de LEITURA). Coluna GerenciaExtra na
// aba Vendedores, separada por vírgula/ponto-e-vírgula (um vendedor pode
// ter mais de uma gerência extra). Cache compartilhado entre todo mundo
// que chama filterByUser — só busca de verdade quando quem está pedindo é
// gerente (admin/vendedor comum nunca precisam disso).
async function resolveVendedoresComAcessoExtra(gerencia) {
    const g = String(gerencia || '').trim().toLowerCase();
    if (!g) return new Set();
    const rows = await withCache('vendedores_raw_filterbyuser', 120, () => getSheetObjects('Vendedores'));
    return new Set(
        rows
            .filter((v) => String(v.GerenciaExtra || '').split(/[;,]/).map((x) => x.trim().toLowerCase()).includes(g))
            .map((v) => String(v.NomeVendedor || '').trim().toLowerCase())
            .filter(Boolean)
    );
}

export async function filterByUser(items, user, type) {
    const profile = String(user.profile || '').trim().toLowerCase();
    const userName = String(user.name || '').trim().toLowerCase();
    const userGer = String(user.gerencia || '').trim().toLowerCase();

    if (hasBroadDataAccess(profile)) return items;

    const extras = profile === 'gerente' ? await resolveVendedoresComAcessoExtra(userGer) : null;

    if (type === 'visits') {
        // Override individual (Admin → editar usuário → "Ver visitas de
        // todos") pra quem precisa enxergar tudo sem ganhar o resto que vem
        // junto com o perfil Admin (painel Admin, Campanhas...).
        if (String(user.permVerTodasVisitas || '').trim().toLowerCase() === 'sim') return items;
        if (profile === 'gerente') {
            return items.filter((item) =>
                String(item['Gerência'] || item.Gerencia || '').trim().toLowerCase() === userGer
                || extras.has(String(item['Vendedor/Gerente'] || '').trim().toLowerCase()));
        }
        return items.filter((item) => String(item['Vendedor/Gerente'] || '').trim().toLowerCase() === userName);
    }

    if (type === 'funil') {
        if (profile === 'gerente') {
            return items.filter((item) =>
                String(item.gerencia || '').trim().toLowerCase() === userGer
                || extras.has(String(item.vendedor || '').trim().toLowerCase()));
        }
        return items.filter((item) => String(item.vendedor || '').trim().toLowerCase() === userName);
    }

    // proposals (e qualquer outro tipo)
    if (profile === 'gerente') {
        return items.filter((item) =>
            String(item.Gerencia || item['Gerência'] || '').trim().toLowerCase() === userGer
            || extras.has(String(item.Vendedor || '').trim().toLowerCase()));
    }
    return items.filter((item) => String(item.Vendedor || '').trim().toLowerCase() === userName);
}

// Exportado pra filterManutencaoByUser (manutencao.js) reusar a mesma regra
// em vez de duplicá-la — Manutenção tem seu próprio filtro de visibilidade
// (não passa por filterByUser acima, que é só Visitas/Propostas/Funil).
export { resolveVendedoresComAcessoExtra };

// ── Rate limit (best-effort, em memória — não é mais o gargalo real) ────

const _rateLimit = new Map();

export function checkRateLimit(email) {
    if (!email) return;
    const key = String(email).toLowerCase().replace(/[^a-z0-9@._-]/gi, '').substring(0, 50);
    const now = Date.now();
    const entry = _rateLimit.get(key);
    if (!entry || now - entry.windowStart > 60000) {
        _rateLimit.set(key, { count: 1, windowStart: now });
        return;
    }
    if (entry.count >= 60) throw new Error('Muitas requisicoes. Aguarde um momento.');
    entry.count += 1;
}
