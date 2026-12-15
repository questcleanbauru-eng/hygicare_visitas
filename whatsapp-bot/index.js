// Robô local de pendências — roda no seu computador. Busca as pendências de
// cada vendedor no App de Visitas (agendamentos, propostas, funil,
// campanhas, contratos, lembretes) e organiza num painel com um botão
// "📋 Copiar" por pessoa — o clique copia a mensagem pronta pra área de
// transferência (e já marca como enviado); é só colar no WhatsApp da
// pessoa e mandar você mesmo.
//
// De propósito, isso NÃO conecta em nada do WhatsApp sozinho: sem Baileys,
// sem QR code, sem sessão pra manter viva. Quem manda a mensagem é você,
// pelo seu WhatsApp/computador de verdade — zero risco de sessão corrompida
// ou número bloqueado.
//
// Horário/dias da semana NÃO ficam fixos aqui — vêm da resposta da API
// (schedule), que por sua vez lê o que foi configurado em Admin >
// Configurações no app. Servem só de REFERÊNCIA em cada coluna do painel
// (não travam nada — você decide quando clicar).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createServer } from 'node:http';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STATE_FILE = join(__dirname, 'estado-envio.json');
const PID_FILE = join(__dirname, 'bot.pid');

const API_URL = process.env.API_URL;
const API_SECRET = process.env.API_SECRET;
// Pro botão "Cadastrar no Admin" do painel abrir o app de verdade — deriva
// da própria API_URL (tira o /api/pendencias-whatsapp do final) em vez de
// precisar de mais uma variável no .env.
const APP_URL = API_URL ? API_URL.replace(/\/api\/.*$/, '/') : '';
// Endpoint do resumo diário (gerente por time + manutenção Open/Close) —
// mesmo domínio/secret de API_URL, só troca o nome do endpoint.
const RESUMO_API_URL = API_URL ? API_URL.replace(/\/api\/.*$/, '/api/resumo-whatsapp') : '';
const INTERVALO_CHECAGEM_MIN = Number(process.env.INTERVALO_CHECAGEM_MIN || 5);
const PORTA_PAINEL = Number(process.env.PORTA_PAINEL || 3344);

if (!API_URL || !API_SECRET) {
    console.error('Faltou configurar API_URL/API_SECRET no .env — copie env.example para .env e preencha.');
    process.exit(1);
}

// Pra parar.bat conseguir encerrar o processo certo mesmo rodando
// escondido (sem janela com título pra mirar) — ver iniciar.bat/parar.bat.
try { writeFileSync(PID_FILE, String(process.pid)); } catch { /* não crítico */ }

// Status ao vivo pro painel (http://localhost:PORTA_PAINEL) — tela local
// simples com os cards de pendência, pra não precisar ficar lendo o
// terminal (que nem abre — ver iniciar.bat).
const painelStatus = {
    ultimaChecagem: null,
    proximaChecagemPrevista: null,
    intervaloChecagemMin: INTERVALO_CHECAGEM_MIN,
    ultimoErro: null,
    schedule: null,
    pausadoNoApp: false,
    enviadoHoje: false,
    // Prévia: pendências de agora, com o texto pronto (mensagemPreview) pra
    // cada categoria — atualizada a cada checagem (ou no botão "Verificar
    // agora"). Nada aqui dispara mensagem nenhuma sozinho.
    destinatariosPrevia: [],
    // Quem tem pendência mas não tem WhatsApp cadastrado — não aparece com
    // botão de envio, só como aviso pro admin cadastrar o telefone.
    semTelefonePrevia: [],
    // Prévia do resumo diário (gerentes + manutenção Open/Close) — schedule
    // e dedup próprios, independentes da pendência acima.
    resumoPrevia: null,
    // Pedido de teste feito no app (Admin) — vira um card com botão de
    // enviar, igual o resto; nunca é mandado sozinho.
    testePendente: null,
    historico: [],
    enviosHoje: 0,
    enviosSemana: 0
};

// As categorias de pendência (cada uma com horário de referência próprio —
// ver CATEGORIA_DEFS mais abaixo) — "inatividade" não tem uma lista de
// itens (é um fato só, "há N dias sem visita").
const CATEGORIAS_PENDENCIA = ['agendamentos', 'propostas', 'funil', 'campanhas', 'inatividade', 'contratos', 'lembretes'];

function estadoVazio() {
    return {
        enviadosHoje: { data: '', categorias: {} },
        resumosEnviadosHoje: { data: '', telefones: [] },
        pausasIndividuais: {},
        ultimoTesteProcessado: 0,
        historico: []
    };
}
function lerEstado() {
    if (!existsSync(STATE_FILE)) return estadoVazio();
    try {
        const parsed = JSON.parse(readFileSync(STATE_FILE, 'utf-8'));
        return { ...estadoVazio(), ...parsed };
    } catch { return estadoVazio(); }
}
function salvarEstado(estado) {
    writeFileSync(STATE_FILE, JSON.stringify(estado, null, 2));
}

// Quem já foi MARCADO como enviado (por você, no painel) hoje — por pessoa
// E por categoria. Resumo diário tem bucket próprio (resumosEnviadosHoje):
// é uma mensagem diferente, a mesma pessoa pode legitimamente "receber"
// pendência e resumo no mesmo dia sem um bloquear o outro.
function estaEnviadoHoje(estado, categoria, telefone) {
    return estado.enviadosHoje.data === hojeChaveLocal() && (estado.enviadosHoje.categorias[categoria] || []).includes(telefone);
}
function marcarEnviadosHoje(categoria, telefones) {
    const estado = lerEstado();
    if (estado.enviadosHoje.data !== hojeChaveLocal()) estado.enviadosHoje = { data: hojeChaveLocal(), categorias: {} };
    if (!estado.enviadosHoje.categorias[categoria]) estado.enviadosHoje.categorias[categoria] = [];
    telefones.forEach((t) => { if (!estado.enviadosHoje.categorias[categoria].includes(t)) estado.enviadosHoje.categorias[categoria].push(t); });
    salvarEstado(estado);
}
function desmarcarEnviadoHoje(categoria, telefone) {
    const estado = lerEstado();
    if (estado.enviadosHoje.data === hojeChaveLocal() && estado.enviadosHoje.categorias[categoria]) {
        estado.enviadosHoje.categorias[categoria] = estado.enviadosHoje.categorias[categoria].filter((t) => t !== telefone);
        salvarEstado(estado);
    }
}
function estaResumoEnviadoHoje(estado, telefone) {
    return estado.resumosEnviadosHoje.data === hojeChaveLocal() && estado.resumosEnviadosHoje.telefones.includes(telefone);
}
function marcarResumosEnviadosHoje(telefones) {
    const estado = lerEstado();
    if (estado.resumosEnviadosHoje.data !== hojeChaveLocal()) estado.resumosEnviadosHoje = { data: hojeChaveLocal(), telefones: [] };
    telefones.forEach((t) => { if (!estado.resumosEnviadosHoje.telefones.includes(t)) estado.resumosEnviadosHoje.telefones.push(t); });
    salvarEstado(estado);
}
function desmarcarResumoEnviadoHoje(telefone) {
    const estado = lerEstado();
    if (estado.resumosEnviadosHoje.data === hojeChaveLocal()) {
        estado.resumosEnviadosHoje.telefones = estado.resumosEnviadosHoje.telefones.filter((t) => t !== telefone);
        salvarEstado(estado);
    }
}

// Pausa manual por pessoa (botão "⏸️ 24h" no card) — some da prévia
// enquanto durar. Expira sozinha depois de "horas" — evita o risco de
// alguém ficar pausado pra sempre só porque esqueceram de reativar.
function estaPausadoIndividualmente(estado, telefone) {
    const p = estado.pausasIndividuais[telefone];
    return !!(p && new Date(p.ate).getTime() > Date.now());
}
function pausarPessoa(telefone, nome, horas) {
    const estado = lerEstado();
    estado.pausasIndividuais[telefone] = { nome: nome || '', ate: new Date(Date.now() + horas * 3600000).toISOString() };
    salvarEstado(estado);
}
function reativarPessoa(telefone) {
    const estado = lerEstado();
    delete estado.pausasIndividuais[telefone];
    salvarEstado(estado);
}

// Registro de cada envio MARCADO (por você, depois de clicar no link do
// WhatsApp) — pro painel mostrar "Últimos envios". Mantém só os 30 mais
// recentes.
function registrarHistorico(entry) {
    const estado = lerEstado();
    estado.historico = [entry, ...estado.historico].slice(0, 30);
    salvarEstado(estado);
}
function atualizarContadoresHistorico() {
    const historico = lerEstado().historico;
    const hoje = hojeChaveLocal();
    const seteDiasAtras = Date.now() - 7 * 86400000;
    painelStatus.historico = historico.slice(0, 8);
    painelStatus.enviosHoje = historico.filter((h) => String(h.quando || '').startsWith(hoje)).length;
    painelStatus.enviosSemana = historico.filter((h) => new Date(h.quando).getTime() >= seteDiasAtras).length;
}

function hojeChaveLocal() {
    // yyyy-mm-dd no fuso de Brasília — evita duplicar/perder marca se o
    // processo reiniciar no mesmo dia, e evita pular o dia errado por UTC.
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const get = (t) => parts.find((p) => p.type === t).value;
    return `${get('year')}-${get('month')}-${get('day')}`;
}

// Cada item vira um bloco de 2-3 linhas — nome em negrito, detalhe embaixo
// com uma seta — em vez de uma linha só "Cliente — detalhe bem comprido",
// que no celular quebrava de um jeito confuso. "formatar" devolve {titulo,
// detalhe, extra?, link?}. Usado só pelo resumo de Manutenção (Open/Close)
// — é o único texto que continua com esse formato mais completo, a pedido
// explícito (os outros viraram compactos — ver listaCompacta).
function listaComLimite(itens, formatar, limite = 10) {
    const linhas = itens.slice(0, limite).map((i) => {
        const { titulo, detalhe, extra, link } = formatar(i);
        let bloco = `• *${titulo}*\n   ↳ ${detalhe}`;
        if (extra) bloco += `\n   💬 _${extra}_`;
        if (link) bloco += `\n   🔗 ${link}`;
        return bloco;
    }).join('\n\n');
    const resto = itens.length > limite ? `\n\n…e mais ${itens.length - limite}.` : '';
    return linhas + resto;
}

// Uma linha por item ("• título — detalhe") em vez do bloco de 2-3 linhas
// acima — mensagem que você mesmo copia e cola não precisa do mesmo tanto
// de formatação que fazia sentido quando era o robô mandando sozinho.
function listaCompacta(itens, formatar, limite = 10) {
    const linhas = itens.slice(0, limite).map((i) => {
        const { titulo, detalhe } = formatar(i);
        return `• ${titulo} — ${detalhe}`;
    }).join('\n');
    const resto = itens.length > limite ? `\n…e mais ${itens.length - limite}.` : '';
    return linhas + resto;
}

// "BRUNO RODRIGUES" -> "Bruno" — só pro cumprimento ficar natural; o resto
// da mensagem mantém o nome como está cadastrado.
function primeiroNome(nomeCompleto) {
    const primeiro = String(nomeCompleto || '').trim().split(/\s+/)[0] || '';
    return primeiro.charAt(0).toUpperCase() + primeiro.slice(1).toLowerCase();
}

// Uma categoria = uma mensagem separada. Cada entrada descreve como extrair
// os itens de "dest", formatar cada um ({titulo, detalhe}) e o limite de
// itens na mensagem.
// Campanhas: "itens" acha o nome de cada CLIENTE pendente (campanha.clientes,
// ver api/pendencias-whatsapp.js) em vez de listar uma linha por campanha
// só com a contagem — assim a mensagem mostra quem falta responder, não só
// "3 cliente(s) pendente(s)". Quando uma campanha tem mais de um cliente, o
// nome da campanha some do final do nome do cliente pra não repetir; só
// aparece no "detalhe" de cada linha.
const CATEGORIA_DEFS = {
    agendamentos: { label: '🔴 Agendamentos vencidos', itens: (d) => d.agendamentos, formatar: (p) => ({ titulo: p.cliente, detalhe: `venceu ${p.dataAgendada} (${p.diasAtraso}d atrás)` }), limite: 10 },
    propostas: { label: '📄 Propostas paradas', itens: (d) => d.propostas, formatar: (p) => ({ titulo: p.cliente, detalhe: `sem atualização há ${p.diasParada}d` }), limite: 10 },
    funil: { label: '📊 Funil parado', itens: (d) => d.funil, formatar: (f) => ({ titulo: f.cliente, detalhe: `sem atualização há ${f.diasParado}d` }), limite: 5 },
    campanhas: {
        label: '📣 Campanhas aguardando resposta',
        itens: (d) => (d.campanhas || []).flatMap((c) => (c.clientes && c.clientes.length ? c.clientes : [`${c.pendentes || 1} cliente(s)`]).map((cliente) => ({ cliente, campanha: c.titulo }))),
        formatar: (it) => ({ titulo: it.cliente, detalhe: `campanha "${it.campanha}"` }),
        limite: 15
    },
    contratos: { label: '📑 Contratos vencendo', itens: (d) => d.contratos, formatar: (c) => ({ titulo: c.cliente, detalhe: c.diasRestantes < 0 ? `venceu há ${-c.diasRestantes}d` : (c.diasRestantes === 0 ? 'vence hoje' : `vence em ${c.diasRestantes}d (${c.fim})`) }), limite: 10 },
    lembretes: { label: '📌 Lembretes administrativos', itens: (d) => d.lembretes, formatar: (l) => ({ titulo: l.texto, detalhe: l.diasRestantes < 0 ? `faltam ${-l.diasRestantes}d (até ${l.dataAlvo})` : l.diasRestantes === 0 ? `é hoje! (${l.dataAlvo})` : `venceu ${l.dataAlvo} (${l.diasRestantes}d atrás) — ainda pendente` }), limite: 10 }
};

// Pra onde o link de cada categoria aponta — mesmo mecanismo de deep-link
// usado pelas notificações push do app (?goto=<página>, ver
// peekGenericGoto/consumeDeepLink em src/js/app.js): a pessoa clica e já
// cai na tela certa, logada ou não, em vez de só abrir a Home.
const CATEGORIA_PAGINA = {
    agendamentos: 'calendar',
    propostas: 'proposals',
    funil: 'funil',
    campanhas: 'campanhas',
    contratos: 'contratos',
    lembretes: 'lembretes',
    inatividade: 'visits'
};

function linkCategoria(categoria) {
    const pagina = CATEGORIA_PAGINA[categoria];
    return pagina ? `${APP_URL}?goto=${pagina}` : APP_URL;
}

function contarItensCategoria(dest, categoria) {
    if (categoria === 'inatividade') return dest.diasSemAtividade ? 1 : 0;
    const def = CATEGORIA_DEFS[categoria];
    return def ? (def.itens(dest) || []).length : 0;
}

// Uma mensagem com UMA seção (a categoria pedida) — texto exato que vai pro
// botão de copiar. Enxuta de propósito: sem saudação formal, sem rodapé de
// login/senha, sem assinatura — isso tudo fazia sentido quando era o robô
// mandando sozinho e sem contexto; copiado e colado por você, a pessoa já
// sabe que é você falando. "inatividade" não tem lista de itens — é um
// fato só, cabe numa linha.
function montarMensagemCategoria(dest, categoria) {
    const nome = primeiroNome(dest.nome);
    const link = linkCategoria(categoria);
    if (categoria === 'inatividade') {
        return `Oi ${nome}! ⏰ ${dest.diasSemAtividade} dias sem visita/prospecção registrada\n🔗 ${link}`;
    }
    const def = CATEGORIA_DEFS[categoria];
    const itens = def.itens(dest) || [];
    return `Oi ${nome}! ${def.label}:\n${listaCompacta(itens, def.formatar, def.limite)}\n🔗 ${link}`;
}

async function buscarPendencias() {
    const res = await fetch(API_URL, { headers: { Authorization: `Bearer ${API_SECRET}` } });
    if (!res.ok) throw new Error(`API respondeu ${res.status}`);
    const json = await res.json();
    if (json.status !== 'success') throw new Error(json.message || 'Erro desconhecido na API.');
    const schedule = json.schedule || { horarios: {}, diasPorCategoria: {}, diasSemana: [1, 2, 3, 4, 5] };
    return { destinatarios: json.data || [], semTelefone: json.semTelefone || [], schedule, pausado: !!json.pausado, teste: json.teste || null };
}

async function buscarResumos(desde) {
    const url = desde ? `${RESUMO_API_URL}?desde=${encodeURIComponent(desde)}` : RESUMO_API_URL;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${API_SECRET}` } });
    if (!res.ok) throw new Error(`API de resumo respondeu ${res.status}`);
    const json = await res.json();
    if (json.status !== 'success') throw new Error(json.message || 'Erro desconhecido na API de resumo.');
    const schedule = json.schedule || { hora: '07:30', diasSemana: [1, 2, 3, 4, 5] };
    return { gerentes: json.gerentes || [], manutencao: json.manutencao || [], pausado: !!json.pausado, schedule };
}

// Resumo semanal do time do gerente (só sai às segundas, somando os 7 dias
// anteriores — ver api/resumo-whatsapp.js).
function montarMensagemResumoGerente(g) {
    const r = g.resumo;
    const partes = [`Oi ${primeiroNome(g.nome)}! 📋 Resumo da semana — ${r.dataResumo}`];

    const visitasTxt = r.visitas.total
        ? r.visitas.porVendedor.slice(0, 10).map((v, i) => `${i + 1}º ${v.nome} — ${v.total}`).join(' · ')
        : 'nenhuma';
    partes.push(`📍 Visitas (${r.visitas.total}): ${visitasTxt}`);

    if (r.agendamentos.vencidosTotal) {
        partes.push(`📌 Agendamentos — ${r.agendamentos.vencidosTotal} vencido(s):\n` +
            listaCompacta(r.agendamentos.vencidos, (a) => ({ titulo: a.vendedor || 'Sem vendedor', detalhe: `${a.cliente} (${a.diasAtraso === 0 ? 'hoje' : `há ${a.diasAtraso}d`})` })));
    }

    if (r.propostasParadas && r.propostasParadas.total) {
        partes.push(`📄 Propostas paradas (${r.propostasParadas.total}):\n` +
            listaCompacta(r.propostasParadas.itens, (p) => ({ titulo: p.vendedor || 'Sem vendedor', detalhe: `${p.cliente} (${p.dias}d)` })));
    }

    if (r.funilParado && r.funilParado.total) {
        partes.push(`📊 Funil parado (${r.funilParado.total}):\n` +
            listaCompacta(r.funilParado.itens, (f) => ({ titulo: f.vendedor || 'Sem vendedor', detalhe: `${f.cliente} (${f.dias}d)` })));
    }

    if (r.relatorios.total) {
        partes.push(`🔧 Relatórios: ${r.relatorios.total} (Aferição ${r.relatorios['aferição']} · SPSP ${r.relatorios.spsp} · Geral ${r.relatorios.geral})`);
    }

    if (g.metas && g.metas.length) {
        partes.push('🎯 Meta: ' + g.metas.map((m) => `${m.nome} ${m.feitas}/${m.meta}${m.feitas >= m.meta ? ' ✅' : ''}`).join(' · '));
    }

    partes.push(`🔗 ${APP_URL}`);
    return partes.join('\n\n');
}

// Resumo de manutenção (Open/Close) — empresa inteira, só pra quem está
// marcado em Admin > Configurações pra receber isso.
function montarMensagemResumoManutencao(m) {
    const partes = [`Olá, *${primeiroNome(m.nome)}*! 👋\n\n🛠️ *Resumo de Manutenção (Open/Close)* — ${m.dataResumo}`];
    partes.push(listaComLimite(m.manutencao, (v) => ({
        titulo: v.cliente,
        detalhe: v.tipo + (v.vendedor ? ' — ' + v.vendedor : ''),
        extra: v.observacao || undefined
    }), 20));
    partes.push(`🔗 Acesse o app: ${APP_URL}`);
    partes.push('_App de Visitas_');
    return partes.join('\n\n');
}

async function atualizarPrevia() {
    const agora = Date.now();
    painelStatus.ultimaChecagem = new Date(agora).toISOString();
    painelStatus.proximaChecagemPrevista = new Date(agora + INTERVALO_CHECAGEM_MIN * 60 * 1000).toISOString();
    const { destinatarios, semTelefone, schedule, pausado, teste } = await buscarPendencias();
    painelStatus.schedule = schedule;
    painelStatus.pausadoNoApp = pausado;
    const estado = lerEstado();
    painelStatus.destinatariosPrevia = destinatarios.map((d) => {
        const p = estado.pausasIndividuais[d.telefone];
        const enviadosPorCategoria = {};
        // Texto exato que o botão de cada categoria vai abrir no WhatsApp —
        // calculado uma vez aqui, igual sempre foi (só que agora é o que
        // de fato vira o link, não só um preview no hover).
        const mensagensPreview = {};
        CATEGORIAS_PENDENCIA.forEach((cat) => {
            enviadosPorCategoria[cat] = estaEnviadoHoje(estado, cat, d.telefone);
            if (contarItensCategoria(d, cat) > 0) mensagensPreview[cat] = montarMensagemCategoria(d, cat);
        });
        return {
            ...d,
            pausadoAte: (p && new Date(p.ate).getTime() > Date.now()) ? p.ate : null,
            enviadosPorCategoria,
            mensagensPreview
        };
    });
    painelStatus.semTelefonePrevia = semTelefone;
    painelStatus.ultimoErro = null;

    const totalPendente = destinatarios.reduce((soma, d) => {
        const estaPausado = estaPausadoIndividualmente(estado, d.telefone);
        if (estaPausado) return soma;
        return soma + CATEGORIAS_PENDENCIA.filter((cat) => contarItensCategoria(d, cat) > 0 && !estaEnviadoHoje(estado, cat, d.telefone)).length;
    }, 0);
    painelStatus.enviadoHoje = destinatarios.length > 0 && totalPendente === 0;

    atualizarContadoresHistorico();
    atualizarTestePendente(teste);
    await atualizarResumoPrevia();
}

// Pedido de teste feito em Admin ("Enviar teste") — antes disparava
// sozinho via Baileys; agora só vira um card com link de WhatsApp. Marca
// como tratado (ultimoTesteProcessado) quando você clica "Confirmar envio".
function atualizarTestePendente(teste) {
    const estado = lerEstado();
    if (!teste || !teste.quando || teste.quando <= estado.ultimoTesteProcessado) {
        painelStatus.testePendente = null;
        return;
    }
    const texto = `✅ Teste do robô — recebeu? Tá tudo certo!`;
    painelStatus.testePendente = { nome: teste.nome, telefone: teste.telefone, quando: teste.quando, texto };
}

// Resumo diário (gerentes + manutenção Open/Close) — schedule e dedup
// PRÓPRIOS (resumosEnviadosHoje), independentes da pendência acima.
async function atualizarResumoPrevia() {
    try {
        const estado = lerEstado();
        const { gerentes, manutencao, schedule, pausado } = await buscarResumos(estado.ultimaDataCobertaManutencao);
        const comStatus = (p, montar) => ({
            nome: p.nome,
            telefone: p.telefone,
            enviadoHoje: estaResumoEnviadoHoje(estado, p.telefone),
            texto: montar(p)
        });
        painelStatus.resumoPrevia = {
            schedule,
            pausado,
            gerentes: gerentes.map((g) => comStatus(g, montarMensagemResumoGerente)),
            manutencao: manutencao.map((m) => comStatus(m, montarMensagemResumoManutencao))
        };
    } catch (err) {
        console.error('Falha ao atualizar prévia do resumo:', err.message);
    }
}

// ── Painel local (http://localhost:PORTA_PAINEL) ────────────────────────
function paginaPainel() {
    return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Robô de Pendências</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Lexend:wght@600;700;800&display=swap">
<style>
  :root {
    color-scheme: light;
    --cat-agendamentos: #ef4444;
    --cat-propostas: #a855f7;
    --cat-funil: #3b82f6;
    --cat-campanhas: #f97316;
    --cat-contratos: #0d9488;
    --cat-lembretes: #eab308;
    --cat-inatividade: #64748b;
    --pin-bg: #eef1ff;
    --pin-border: #c9cffa;
    --pin-text: #3b3fa0;
    --pin-accent: #6366f1;
  }
  * { box-sizing: border-box; }
  h1, .card-title, .progress-title { font-family: "Lexend", -apple-system, system-ui, sans-serif; }
  body {
    font-family: -apple-system, system-ui, Segoe UI, Roboto, sans-serif;
    max-width: 1800px; margin: 0 auto; padding: 2rem 2rem 3rem;
    background: #f6f7fa; color: #0f172a; min-height: 100vh;
  }
  header { display: flex; align-items: center; gap: 0.8rem; margin-bottom: 1.4rem; flex-wrap: wrap; }
  header .icon-box {
    width: 44px; height: 44px; border-radius: 12px; display: flex; align-items: center; justify-content: center;
    font-size: 1.3rem; background: #dcfce7;
  }
  header h1 { font-size: 1.25rem; margin: 0; font-weight: 800; letter-spacing: -0.01em; }
  header p { margin: 0.1rem 0 0; font-size: 0.82rem; color: #64748b; }
  .header-actions { display: flex; gap: 0.6rem; margin-left: auto; align-items: center; flex-wrap: wrap; }

  .banner {
    display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap;
    border: 1px solid transparent; border-radius: 16px;
    padding: 1.1rem 1.4rem; margin-bottom: 1.1rem;
  }
  .banner.manual { background: #eef2ff; border-color: #c7d2fe; }
  .banner.warn { background: #fffbeb; border-color: #fde68a; }
  .banner.paused { background: #f1f5f9; border-color: #e2e8f0; }
  .banner-left { display: flex; align-items: flex-start; gap: 0.8rem; min-width: 0; }
  .banner-icon { font-size: 1.3rem; flex-shrink: 0; line-height: 1.35; }
  .banner-title { font-size: 1.05rem; font-weight: 800; margin: 0; }
  .banner-sub { font-size: 0.82rem; margin: 0.2rem 0 0; line-height: 1.45; }
  .banner.manual .banner-title, .banner.manual .banner-sub { color: #3730a3; }
  .banner.warn .banner-title, .banner.warn .banner-sub { color: #92400e; }
  .banner.paused .banner-title, .banner.paused .banner-sub { color: #475569; }
  .banner-cta {
    flex-shrink: 0; width: auto; padding: 0.6rem 1.1rem; border-radius: 10px; font-size: 0.82rem; font-weight: 700;
    white-space: nowrap; background: #b45309; color: #fff; border: none; text-decoration: none; display: inline-flex; align-items: center;
  }
  .banner-cta:hover { background: #92400e; }

  .status-strip {
    display: flex; flex-wrap: wrap; align-items: center; row-gap: 0.4rem; column-gap: 0.9rem;
    background: #ffffff; border: 1px solid #e5e9f0; border-radius: 12px; padding: 0.7rem 1.1rem;
    margin-bottom: 1.1rem; font-size: 0.82rem; color: #475569;
  }
  .status-strip .sep { color: #cbd5e1; }
  .status-strip b { color: #0f172a; font-weight: 700; }
  .status-strip .err-line { flex-basis: 100%; color: #dc2626; font-size: 0.78rem; font-weight: 600; }

  .avatar {
    width: 34px; height: 34px; border-radius: 999px; flex-shrink: 0; display: flex; align-items: center; justify-content: center;
    font-size: 0.68rem; font-weight: 800; color: #fff;
  }

  .progress-block {
    background: #ffffff; border: 1px solid #e5e9f0; border-radius: 16px; padding: 0.95rem 1.2rem;
    margin-bottom: 1.1rem; display: flex; align-items: center; gap: 1rem; flex-wrap: wrap;
  }
  .progress-ring { position: relative; width: 52px; height: 52px; flex-shrink: 0; }
  .progress-ring svg { transform: rotate(-90deg); }
  .progress-ring .track { fill: none; stroke: #e5e9f0; stroke-width: 5; }
  .progress-ring .fill { fill: none; stroke: #22c55e; stroke-width: 5; stroke-linecap: round; transition: stroke-dashoffset 0.4s ease; }
  .progress-ring .num { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 0.68rem; font-weight: 800; font-variant-numeric: tabular-nums; }
  .progress-text { flex: 1; min-width: 180px; }
  .progress-title { font-weight: 800; font-size: 0.92rem; }
  .progress-sub { font-size: 0.78rem; color: #64748b; margin-top: 0.15rem; }
  .progress-chips { display: flex; gap: 0.4rem; flex-wrap: wrap; }
  .chip { font-size: 0.68rem; font-weight: 700; padding: 0.22rem 0.6rem; border-radius: 999px; background: #f8fafc; border: 1px solid #e5e9f0; color: #64748b; white-space: nowrap; }
  .chip b { color: #0f172a; font-variant-numeric: tabular-nums; }

  .pin-card {
    background: var(--pin-bg); border: 1px solid var(--pin-border); border-radius: 16px; padding: 0.9rem 1.1rem;
    margin-bottom: 0.7rem; display: flex; align-items: center; gap: 0.8rem; flex-wrap: wrap;
  }
  .pin-card .avatar { width: 42px; height: 42px; font-size: 0.85rem; background: var(--pin-accent); }
  .pin-label { font-size: 0.64rem; font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; color: var(--pin-text); margin-bottom: 0.1rem; }
  .pin-nome { font-weight: 800; font-size: 0.92rem; color: #0f172a; }
  .pin-right { margin-left: auto; }

  .card {
    background: #ffffff; border: 1px solid #e5e9f0; border-radius: 16px; padding: 1.25rem 1.3rem;
    box-shadow: 0 1px 3px rgba(15,23,42,0.04);
  }
  .card-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 1rem; gap: 0.5rem; flex-wrap: wrap; }
  .card-title { display: flex; align-items: center; gap: 0.4rem; font-size: 0.78rem; font-weight: 800; color: #475569; text-transform: uppercase; letter-spacing: 0.04em; }
  .card-collapse-btn { width: auto; background: transparent; border: none; padding: 0.1rem 0.3rem; font-size: 0.85rem; color: #94a3b8; cursor: pointer; transition: transform 0.15s; }
  .card-collapse-btn:hover { color: #475569; }
  .card-collapse-btn.collapsed { transform: rotate(-90deg); }

  button {
    width: 100%; padding: 0.85rem; border-radius: 12px; font-size: 0.9rem; font-weight: 700;
    cursor: pointer; transition: transform 0.1s, opacity 0.15s, background 0.15s;
  }
  button:active { transform: scale(0.98); }
  button:disabled { opacity: 0.55; cursor: default; }
  .btn-primario { background: #2563eb; color: #fff; border: none; }
  .btn-primario:hover:not(:disabled) { background: #1d4ed8; }
  .btn-perigo-outline { background: #fff; color: #dc2626; border: 1.5px solid #fecaca; }
  .btn-perigo-outline:hover:not(:disabled) { background: #fef2f2; }
  .btn-sm { width: auto; padding: 0.55rem 0.95rem; border-radius: 10px; font-size: 0.82rem; }
  .feedback-ok { font-size: 0.82rem; color: #16a34a; font-weight: 600; text-align: right; margin: -0.7rem 0 1rem; }
  .hint { font-size: 0.76rem; color: #94a3b8; margin-top: 0.5rem; text-align: center; line-height: 1.5; }

  .kanban-head-row { display: flex; justify-content: space-between; align-items: center; gap: 0.6rem; flex-wrap: wrap; margin-bottom: 1rem; }
  .kanban-legend { display: flex; gap: 1rem; font-size: 0.74rem; color: #64748b; font-weight: 600; }
  .kanban-legend span { display: inline-flex; align-items: center; gap: 0.35rem; }
  .legend-dot { width: 9px; height: 9px; border-radius: 999px; display: inline-block; }
  .legend-dot.on { background: #22c55e; }
  .legend-dot.off { background: #cbd5e1; }

  .kanban-wrap { display: flex; gap: 0.8rem; overflow-x: auto; padding-bottom: 0.3rem; margin: 0 -0.1rem; }
  .kanban-col { flex: 1 1 260px; min-width: 260px; background: #f8fafc; border: 1px solid #eef2f7; border-top: 3px solid #cbd5e1; border-radius: 12px; padding: 0.7rem; display: flex; flex-direction: column; gap: 0.5rem; max-height: 560px; }
  .kanban-col.c-agendamentos { border-top-color: var(--cat-agendamentos); }
  .kanban-col.c-propostas { border-top-color: var(--cat-propostas); }
  .kanban-col.c-funil { border-top-color: var(--cat-funil); }
  .kanban-col.c-campanhas { border-top-color: var(--cat-campanhas); }
  .kanban-col.c-contratos { border-top-color: var(--cat-contratos); }
  .kanban-col.c-lembretes { border-top-color: var(--cat-lembretes); }
  .kanban-col.desligada { opacity: 0.55; }
  .kanban-desligada-tag { font-size: 0.64rem; font-weight: 800; text-transform: uppercase; color: #94a3b8; background: #f1f5f9; padding: 0.05rem 0.4rem; border-radius: 999px; margin-left: 0.3rem; }
  .kanban-col-head { display: flex; justify-content: space-between; align-items: center; gap: 0.4rem; font-size: 0.78rem; font-weight: 800; color: #475569; padding: 0 0.1rem; }
  .kanban-col-sub { font-size: 0.68rem; font-weight: 600; color: #94a3b8; padding: 0 0.1rem 0.4rem; }
  .kanban-count { flex-shrink: 0; background: #e2e8f0; color: #475569; font-size: 0.7rem; font-weight: 800; padding: 0.1rem 0.5rem; border-radius: 999px; }
  .kanban-cards { display: flex; flex-direction: column; gap: 0.5rem; overflow-y: auto; flex: 1 1 auto; min-height: 0; }
  .kanban-card { background: #fff; border: 1px solid #e5e9f0; border-radius: 10px; padding: 0.6rem 0.7rem; }
  .kanban-card[title] { cursor: help; }
  .kanban-card.recebe { border-color: #86efac; background: #f0fdf4; }
  .kanban-card.ja-enviado { border-color: #bfdbfe; background: #eff6ff; }
  .kanban-card-top { display: flex; align-items: center; gap: 0.5rem; }
  .kanban-card-id { flex: 1; min-width: 0; }
  .kanban-card-nome { font-size: 0.82rem; font-weight: 700; color: #0f172a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .kanban-card-badge { flex-shrink: 0; font-size: 0.72rem; font-weight: 800; background: #dbeafe; color: #1d4ed8; padding: 0.1rem 0.5rem; border-radius: 999px; white-space: nowrap; }
  .kanban-card-badge.warn { background: #fef3c7; color: #92400e; }
  .kanban-card-detalhe { font-size: 0.74rem; color: #64748b; margin-top: 0.1rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .kanban-card-fone { font-size: 0.68rem; color: #94a3b8; margin-top: 0.15rem; font-variant-numeric: tabular-nums; }
  .kanban-card-status { display: flex; justify-content: space-between; align-items: center; gap: 0.4rem; margin-top: 0.35rem; }
  .kanban-card-status .ok { color: #16a34a; font-weight: 700; font-size: 0.7rem; }
  .kanban-card-status .no { color: #94a3b8; font-weight: 600; font-size: 0.7rem; }
  .kanban-card-status .enviado { color: #2563eb; font-weight: 700; font-size: 0.7rem; }
  .kanban-card-dias { flex-shrink: 0; font-size: 0.68rem; font-weight: 700; padding: 0.1rem 0.5rem; border-radius: 999px; background: #fef3c7; color: #92400e; white-space: nowrap; }
  .kanban-card-actions { display: flex; gap: 0.35rem; margin-top: 0.45rem; }
  .kanban-card-actions button, .kanban-card-actions a {
    width: auto; flex: 1; padding: 0.3rem 0.3rem; font-size: 0.66rem; font-weight: 700; border-radius: 7px; border: 1px solid #e5e9f0;
    background: #f8fafc; color: #475569; cursor: pointer; text-decoration: none; text-align: center; display: flex; align-items: center; justify-content: center; gap: 0.25rem;
  }
  .kanban-card-actions button:hover:not(:disabled), .kanban-card-actions a:hover { background: #eef2f7; }
  .kanban-card-actions button.pausado { background: #fef3c7; color: #92400e; border-color: #fde68a; }
  .kanban-card-actions .btn-zap { background: #22c55e; color: #06230f; border-color: transparent; font-weight: 800; }
  .kanban-card-actions .btn-zap:hover { background: #16a34a; }
  .kanban-mais { width: auto; background: transparent; border: none; font-size: 0.74rem; color: #2563eb; font-weight: 700; text-align: center; padding: 0.3rem 0; cursor: pointer; }
  .kanban-mais:hover { text-decoration: underline; }
  .kanban-vazio { font-size: 0.78rem; color: #94a3b8; text-align: center; padding: 1rem 0; }

  .btn-zap-sm { background: #22c55e; color: #06230f; text-decoration: none; font-size: 0.76rem; font-weight: 800; padding: 0.4rem 0.9rem; border-radius: 8px; white-space: nowrap; display: inline-flex; align-items: center; gap: 0.3rem; }
  .btn-zap-sm:hover { background: #16a34a; }
  .btn-desfazer { width: auto; background: none; border: none; color: #94a3b8; font-size: 0.72rem; font-weight: 700; text-decoration: underline; cursor: pointer; padding: 0; margin-left: 0.5rem; }
  .btn-desfazer:hover { color: #475569; }

  .semwhats-intro { font-size: 0.76rem; color: #92400e; margin: 0 0 0.5rem; line-height: 1.4; }
  .semwhats-rows { display: flex; flex-direction: column; }
  @media (min-width: 1400px) { .semwhats-rows { display: grid; grid-template-columns: 1fr 1fr; column-gap: 1.3rem; } }
  .inatividade-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 0.6rem; }
  .semwhats-row { display: flex; justify-content: space-between; align-items: center; gap: 0.6rem; padding: 0.5rem 0; border-bottom: 1px solid #fde68a; }
  .semwhats-row:last-child { border-bottom: none; }
  .semwhats-nome { font-weight: 700; font-size: 0.82rem; color: #0f172a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .semwhats-right { display: flex; align-items: center; gap: 0.6rem; flex-shrink: 0; }
  .semwhats-pend { font-size: 0.74rem; color: #92400e; white-space: nowrap; }
  .semwhats-cadastrar { font-size: 0.76rem; color: #2563eb; font-weight: 700; text-decoration: none; }
  .semwhats-cadastrar:hover { text-decoration: underline; }

  #historico-lista { display: flex; flex-direction: column; }
  @media (min-width: 1400px) { #historico-lista { display: grid; grid-template-columns: 1fr 1fr; column-gap: 1.3rem; } }
  .hist-item { display: flex; align-items: center; justify-content: space-between; gap: 0.6rem; padding: 0.65rem 0; border-bottom: 1px solid #eef2f7; }
  .hist-item:last-child { border-bottom: none; padding-bottom: 0; }
  .hist-item:first-child { padding-top: 0; }
  .hist-left { display: flex; align-items: center; gap: 0.6rem; min-width: 0; }
  .hist-icon { flex-shrink: 0; width: 20px; height: 20px; border-radius: 999px; display: flex; align-items: center; justify-content: center; font-size: 0.7rem; font-weight: 800; background: #dcfce7; color: #16a34a; }
  .hist-nome { font-size: 0.85rem; font-weight: 600; color: #0f172a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hist-nome .det { color: #64748b; font-weight: 400; }
  .hist-quando { flex-shrink: 0; font-size: 0.76rem; color: #94a3b8; }

  .vazio { font-size: 0.85rem; color: #94a3b8; text-align: center; padding: 1rem 0; }
</style>
</head>
<body>
  <header>
    <span class="icon-box">📱</span>
    <div>
      <h1>Robô de Pendências</h1>
      <p>App de Visitas · você envia, ele organiza</p>
    </div>
    <div class="header-actions">
      <button class="btn-primario btn-sm" id="btn-verificar" title="Só atualiza a lista — nenhuma mensagem é enviada.">🔍 Verificar agora</button>
      <button class="btn-perigo-outline btn-sm" id="btn-parar">⏹ Parar robô</button>
    </div>
  </header>
  <p class="feedback-ok" id="feedback-verificar" style="display:none"></p>

  <div class="banner" id="banner">Carregando...</div>
  <div class="status-strip" id="status-strip"></div>

  <div class="progress-block">
    <div class="progress-ring">
      <svg width="52" height="52" viewBox="0 0 52 52">
        <circle class="track" cx="26" cy="26" r="22"></circle>
        <circle class="fill" id="progress-ring-fill" cx="26" cy="26" r="22" stroke-dasharray="138.2" stroke-dashoffset="138.2"></circle>
      </svg>
      <div class="num" id="progress-ring-num">0/0</div>
    </div>
    <div class="progress-text">
      <div class="progress-title" id="progress-title">—</div>
      <div class="progress-sub" id="progress-sub"></div>
    </div>
    <div class="progress-chips" id="progress-chips"></div>
  </div>

  <div class="card" id="fixados-card" style="display:none;margin-bottom:1.1rem">
    <div class="card-head"><span class="card-title">📌 Fixado</span></div>
    <div id="fixados-board"></div>
  </div>

  <div class="card" id="teste-card" style="display:none;margin-bottom:1.1rem">
    <div class="card-head"><span class="card-title">🧪 Teste pedido pelo app</span></div>
    <div id="teste-board"></div>
  </div>

  <div class="card" style="margin-bottom:1.1rem">
    <div class="kanban-head-row">
      <span class="card-title">📋 Pendências por tipo</span>
      <div class="kanban-legend">
        <span><span class="legend-dot on"></span>Pronto pra copiar</span>
        <span><span class="legend-dot off"></span>Sem WhatsApp</span>
      </div>
    </div>
    <div class="kanban-wrap" id="kanban-board">—</div>
  </div>

  <div class="card" style="margin-bottom:1.1rem">
    <div class="card-head">
      <span class="card-title">🕒 Últimos envios</span>
      <button type="button" class="card-collapse-btn" id="btn-toggle-historico" aria-label="Mostrar/esconder últimos envios">▾</button>
    </div>
    <div id="historico-lista"></div>
  </div>

  <div class="card" id="resumo-card" style="display:none;margin-bottom:1.1rem">
    <div class="card-head">
      <span class="card-title">📋 Resumo semanal · Gerentes</span>
      <span class="kanban-count" id="resumo-card-count">0</span>
    </div>
    <div id="resumo-board"></div>
  </div>

  <div class="card" id="inatividade-card" style="display:none;margin-bottom:1.1rem">
    <div class="card-head">
      <span class="card-title">⏰ Inatividade</span>
      <span class="kanban-count" id="inatividade-card-count">0</span>
    </div>
    <div class="kanban-col-sub" id="inatividade-card-sub"></div>
    <div class="inatividade-grid" id="inatividade-board"></div>
  </div>

  <div class="card" id="semwhats-card" style="display:none">
    <div class="card-head">
      <span class="card-title">⚠️ Sem WhatsApp cadastrado</span>
      <span class="kanban-count" id="semwhats-card-count" style="background:#fef3c7;color:#92400e">0</span>
    </div>
    <div id="sem-whatsapp-board"></div>
  </div>

<script>
const APP_URL = ${JSON.stringify(APP_URL)};
let proximaChecagemMs = null;

function formatHora(iso) {
  return iso ? new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '—';
}

function formatRelativo(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  const hoje = new Date();
  const mesmodia = d.toDateString() === hoje.toDateString();
  if (mesmodia) return 'hoje, ' + formatHora(iso);
  const ontem = new Date(hoje); ontem.setDate(ontem.getDate() - 1);
  if (d.toDateString() === ontem.toDateString()) return 'ontem, ' + formatHora(iso);
  const dias = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  return dias[d.getDay()] + ', ' + formatHora(iso);
}

function listaNomes(nomes) {
  if (!nomes.length) return '';
  if (nomes.length === 1) return nomes[0];
  if (nomes.length === 2) return nomes[0] + ' e ' + nomes[1];
  return nomes.slice(0, -1).join(', ') + ' e ' + nomes[nomes.length - 1];
}

function escapeAttr(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

// "CARLOS MENDES" -> "CM" — pro circulozinho de avatar nos cards.
function iniciais(nome) {
  const partes = String(nome || '?').trim().split(/\s+/);
  const primeiras = (partes[0]?.[0] || '') + (partes.length > 1 ? partes[partes.length - 1][0] : '');
  return primeiras.toUpperCase() || '?';
}

function renderBanner(s) {
  const el = document.getElementById('banner');
  const comTel = (s.destinatariosPrevia || []).length;
  const semTel = (s.semTelefonePrevia || []).length;
  const total = comTel + semTel;
  let classe = 'manual';
  let icone = '💬';
  let titulo = 'Envio manual — nada sai sem seu clique';
  let sub = 'O robô só organiza quem está pendente. Clique em "Copiar" em cada card, cole no WhatsApp da pessoa e envie você mesmo.';
  let cta = '';

  if (s.pausadoNoApp) {
    classe = 'paused'; icone = '⏸️'; titulo = 'Pausado';
    sub = 'Avisos desligados em Admin &gt; Configurações — os cards abaixo continuam só de referência.';
  } else if (total > 0 && semTel > 0) {
    classe = 'warn'; icone = '⚠️';
    titulo = semTel + ' de ' + total + (total === 1 ? ' pessoa está' : ' pessoas estão') + ' sem WhatsApp cadastrado';
    const nomes = (s.semTelefonePrevia || []).map((d) => d.nome);
    sub = nomes.length ? (listaNomes(nomes) + (nomes.length === 1 ? ' não aparece' : ' não aparecem') + ' com botão de envio até cadastrar o telefone.') : '';
    cta = '<a class="banner-cta" href="' + APP_URL + '?goto=admin" target="_blank" rel="noopener">Cadastrar no Admin →</a>';
  }

  el.className = 'banner ' + classe;
  el.innerHTML = \`
    <div class="banner-left">
      <span class="banner-icon">\${icone}</span>
      <div>
        <p class="banner-title">\${titulo}</p>
        <p class="banner-sub">\${sub}</p>
      </div>
    </div>
    \${cta}
  \`;
}

const CATEGORIA_LABEL_CURTO = { agendamentos: 'Agend', propostas: 'Prop', funil: 'Funil', campanhas: 'Camp', inatividade: 'Inativ', contratos: 'Contr', lembretes: 'Lembr' };

function renderStatusStrip(s) {
  let janela = '—';
  let janelaTitle = 'Horário de referência de cada categoria';
  if (s.schedule && s.schedule.horarios) {
    const entradas = Object.entries(s.schedule.horarios).filter(([, h]) => h);
    if (entradas.length) {
      const horas = entradas.map(([, h]) => h).sort();
      janela = horas[0] + '–' + horas[horas.length - 1];
      janelaTitle = entradas.map(([cat, h]) => (CATEGORIA_LABEL_CURTO[cat] || cat) + ' ' + h).join(' · ');
    }
  }
  const checagem = s.ultimaChecagem ? formatHora(s.ultimaChecagem) : '—';
  document.getElementById('status-strip').innerHTML = \`
    <span title="\${janelaTitle}">Horários de referência <b>\${janela}</b></span>
    <span class="sep">·</span>
    <span>Última atualização <b>\${checagem}</b></span>
    <span class="sep">·</span>
    <span>Próxima em <b id="countdown-num">--:--</b></span>
    <span class="sep">·</span>
    <span>Marcadas hoje <b>\${s.enviosHoje || 0}</b> · semana <b>\${s.enviosSemana || 0}</b></span>
    \${s.ultimoErro ? '<span class="err-line">⚠️ ' + s.ultimoErro + '</span>' : ''}
  \`;
}

// Pendências organizadas em colunas por TIPO (estilo kanban) — números
// grandes (uma pessoa pode acumular várias dezenas) ficam muito mais
// fáceis de ver de relance do que rolando uma lista comprida por pessoa.
const KANBAN_DEFS = [
  { key: 'agendamentos', classe: 'c-agendamentos', label: '🔴 Agendamentos', getItens: (d) => d.agendamentos, detalhe: (p) => p.cliente, contagem: (n) => n + (n === 1 ? ' item' : ' itens'), dias: (p) => p.diasAtraso },
  { key: 'propostas', classe: 'c-propostas', label: '📄 Propostas', getItens: (d) => d.propostas, detalhe: (p) => p.cliente, contagem: (n) => n + (n === 1 ? ' proposta' : ' propostas') },
  { key: 'funil', classe: 'c-funil', label: '📊 Funil', getItens: (d) => d.funil, detalhe: (f) => f.cliente, contagem: (n) => n + (n === 1 ? ' cliente' : ' clientes') },
  { key: 'campanhas', classe: 'c-campanhas', label: '📣 Campanhas', getItens: (d) => d.campanhas, detalhe: (c) => c.titulo, contagem: (n) => n + (n === 1 ? ' campanha' : ' campanhas') },
  { key: 'contratos', classe: 'c-contratos', label: '📑 Contratos', getItens: (d) => d.contratos, detalhe: (c) => c.cliente, contagem: (n) => n + (n === 1 ? ' contrato' : ' contratos') },
  { key: 'lembretes', classe: 'c-lembretes', label: '📌 Lembretes', getItens: (d) => d.lembretes, detalhe: (l) => l.texto, contagem: (n) => n + (n === 1 ? ' lembrete' : ' lembretes') }
];
const LIMITE_CARDS_COLUNA = 5;
const LIMITE_LINHAS_SEM_WHATSAPP = 7;
const colunasExpandidas = new Set();
let ultimoStatusParaKanban = null;

function adminLink(email) {
  return APP_URL + (email ? ('?editUser=' + encodeURIComponent(email)) : '?goto=admin');
}

const DIA_ABREV = { 0: 'dom', 1: 'seg', 2: 'ter', 3: 'qua', 4: 'qui', 5: 'sex', 6: 'sáb' };
function diasResumoTexto(dias) {
  if (!dias || !dias.length) return 'nenhum dia';
  if (dias.length === 7) return 'todo dia';
  const ordem = [1, 2, 3, 4, 5, 6, 0];
  const ordenados = ordem.filter((d) => dias.includes(d));
  const seq = [1, 2, 3, 4, 5];
  if (ordenados.length === 5 && seq.every((d) => dias.includes(d))) return 'seg–sex';
  return ordenados.map((d) => DIA_ABREV[d]).join(', ');
}
function subtituloCategoria(s, categoria) {
  const hora = (s.schedule && s.schedule.horarios && s.schedule.horarios[categoria]) || '—';
  const dias = s.schedule && s.schedule.diasPorCategoria && s.schedule.diasPorCategoria[categoria];
  return '⏰ ' + hora + ' · 📅 ' + diasResumoTexto(dias);
}

function montarColunasKanban(s) {
  const todos = [
    ...(s.destinatariosPrevia || []).map((d) => Object.assign({ temTelefone: true }, d)),
    ...(s.semTelefonePrevia || []).map((d) => Object.assign({ temTelefone: false }, d))
  ];
  return KANBAN_DEFS.map(({ key, classe, label, getItens, detalhe, contagem, dias }) => ({
    key, classe, label,
    cards: todos
      .filter((d) => getItens(d) && getItens(d).length)
      .map((d) => {
        const itens = getItens(d);
        const diasValor = dias ? dias(itens[0]) : null;
        return {
          categoria: key, nome: d.nome, temTelefone: d.temTelefone, telefone: d.telefone, pausadoAte: d.pausadoAte || null,
          jaEnviadoHoje: !!(d.enviadosPorCategoria && d.enviadosPorCategoria[key]),
          count: itens.length, badge: contagem(itens.length),
          detalhe: detalhe(itens[0]) + (itens.length > 1 ? ' +' + (itens.length - 1) : ''),
          dias: diasValor,
          mensagemPreview: (d.mensagensPreview && d.mensagensPreview[key]) || ''
        };
      })
      .sort((a, b) => b.count - a.count)
  }));
}

function montarCardsInatividade(s) {
  const todos = [
    ...(s.destinatariosPrevia || []).map((d) => Object.assign({ temTelefone: true }, d)),
    ...(s.semTelefonePrevia || []).map((d) => Object.assign({ temTelefone: false }, d))
  ];
  return todos.filter((d) => d.diasSemAtividade)
    .map((d) => ({
      categoria: 'inatividade', nome: d.nome, temTelefone: d.temTelefone, telefone: d.telefone, pausadoAte: d.pausadoAte || null,
      jaEnviadoHoje: !!(d.enviadosPorCategoria && d.enviadosPorCategoria.inatividade),
      count: d.diasSemAtividade, badge: 'há ' + d.diasSemAtividade + ' dias', detalhe: '', dias: null,
      mensagemPreview: (d.mensagensPreview && d.mensagensPreview.inatividade) || ''
    }))
    .sort((a, b) => b.count - a.count);
}

function kanbanCardHtml(card) {
  const acoes = card.temTelefone ? \`
    <div class="kanban-card-actions">
      \${card.jaEnviadoHoje
        ? '<button type="button" data-action="desfazer" data-categoria="' + card.categoria + '" data-telefone="' + card.telefone + '">↺ desfazer</button>'
        : '<button type="button" class="btn-zap" data-action="copiar-enviar" data-categoria="' + card.categoria + '" data-telefone="' + escapeAttr(card.telefone) + '" data-nome="' + escapeAttr(card.nome) + '" data-pendencias="' + card.count + '" data-texto="' + escapeAttr(card.mensagemPreview) + '">📋 Copiar</button>'}
      \${card.pausadoAte
        ? '<button type="button" class="pausado" data-action="reativar" data-telefone="' + card.telefone + '" data-nome="' + card.nome + '">▶️ Reativar</button>'
        : '<button type="button" data-action="pausar" data-telefone="' + card.telefone + '" data-nome="' + card.nome + '">⏸️ 24h</button>'}
    </div>
  \` : '';
  let statusHtml = '<span class="no">sem WhatsApp</span>';
  if (card.temTelefone) {
    if (card.pausadoAte) statusHtml = '<span class="no">⏸️ pausado até ' + formatHora(card.pausadoAte) + '</span>';
    else if (card.jaEnviadoHoje) statusHtml = '<span class="enviado">✓ marcado como enviado</span>';
    else statusHtml = '<span class="ok">pronto pra copiar</span>';
  }
  const previewAttr = card.mensagemPreview ? \` title="\${escapeAttr(card.mensagemPreview)}"\` : '';
  return \`
    <div class="kanban-card \${card.temTelefone ? 'recebe' : ''} \${card.jaEnviadoHoje ? 'ja-enviado' : ''}"\${previewAttr}>
      <div class="kanban-card-top">
        <div class="avatar" style="background:var(--cat-\${card.categoria})">\${iniciais(card.nome)}</div>
        <div class="kanban-card-id">
          <div class="kanban-card-nome">\${card.nome}</div>
          \${card.detalhe ? '<div class="kanban-card-detalhe">' + card.detalhe + '</div>' : ''}
        </div>
        <span class="kanban-card-badge \${card.temTelefone ? '' : 'warn'}">\${card.badge}</span>
      </div>
      \${card.temTelefone ? '<div class="kanban-card-fone">' + card.telefone + '</div>' : ''}
      <div class="kanban-card-status">
        \${statusHtml}
        \${card.dias ? '<span class="kanban-card-dias">há ' + card.dias + ' dias</span>' : ''}
      </div>
      \${acoes}
    </div>
  \`;
}

function maisBotaoHtml(key, resto, expandido, totalCount) {
  if (resto > 0) return '<button type="button" class="kanban-mais" data-col="' + key + '">+' + resto + ' mais</button>';
  if (expandido && totalCount > LIMITE_CARDS_COLUNA) return '<button type="button" class="kanban-mais" data-col="' + key + '">mostrar menos</button>';
  return '';
}

function renderKanban(s) {
  ultimoStatusParaKanban = s;
  const board = document.getElementById('kanban-board');
  if (s.pausadoNoApp) { board.innerHTML = '<p class="vazio">⏸️ Pausado em Admin &gt; Configurações — ninguém recebe enquanto isso.</p>'; return; }
  const cols = montarColunasKanban(s);
  if (!cols.some((c) => c.cards.length)) {
    board.innerHTML = s.enviadoHoje
      ? '<p class="vazio">✅ Tudo marcado como enviado hoje. Nada de novo desde então.</p>'
      : '<p class="vazio">Ninguém com pendência no momento.</p>';
    return;
  }
  const ativos = (s.schedule && s.schedule.ativos) || {};
  board.innerHTML = cols.map((c) => {
    const expandido = colunasExpandidas.has(c.key);
    const visiveis = expandido ? c.cards : c.cards.slice(0, LIMITE_CARDS_COLUNA);
    const resto = expandido ? 0 : c.cards.length - visiveis.length;
    const desligada = ativos[c.key] === false;
    return \`
    <div class="kanban-col \${c.classe} \${desligada ? 'desligada' : ''}">
      <div class="kanban-col-head"><span>\${c.label}\${desligada ? ' <span class="kanban-desligada-tag">desligada</span>' : ''}</span><span class="kanban-count">\${c.cards.length}</span></div>
      <div class="kanban-col-sub">\${subtituloCategoria(s, c.key)}</div>
      <div class="kanban-cards">
        \${visiveis.length ? visiveis.map(kanbanCardHtml).join('') : '<p class="kanban-vazio">Nenhuma pendência</p>'}
        \${maisBotaoHtml(c.key, resto, expandido, c.cards.length)}
      </div>
    </div>
  \`;
  }).join('');
}

// Compartilhado pelos cards de "Pendências por tipo" e "Inatividade".
async function tratarAcaoCard(ev) {
  const btnCopiar = ev.target.closest('[data-action="copiar-enviar"]');
  if (btnCopiar) {
    const { telefone, categoria, nome, pendencias, texto } = btnCopiar.dataset;
    const textoOriginal = btnCopiar.textContent;
    try {
      await navigator.clipboard.writeText(texto);
    } catch (e) {
      btnCopiar.textContent = 'Não copiou — copie manualmente';
      setTimeout(() => { btnCopiar.textContent = textoOriginal; }, 2500);
      return true;
    }
    // Copiado com sucesso — já marca como enviado (pedido explícito: você
    // considera enviado no momento de copiar, não precisa de outro clique).
    fetch('/marcar-enviado', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telefone, categoria, nome, pendencias }) })
      .catch(() => {})
      .finally(atualizar);
    return true;
  }
  const btnDesfazer = ev.target.closest('[data-action="desfazer"]');
  if (btnDesfazer) {
    const { telefone, categoria } = btnDesfazer.dataset;
    try { await fetch('/desmarcar-enviado', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telefone, categoria }) }); } catch (e) {}
    await atualizar();
    return true;
  }
  const btnPausa = ev.target.closest('[data-action="pausar"], [data-action="reativar"]');
  if (btnPausa) {
    const telefone = btnPausa.dataset.telefone;
    const nome = btnPausa.dataset.nome;
    const url = btnPausa.dataset.action === 'pausar' ? '/pausar-pessoa' : '/reativar-pessoa';
    btnPausa.disabled = true;
    try { await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telefone, nome }) }); } catch (e) {}
    await atualizar();
    return true;
  }
  return false;
}

document.getElementById('kanban-board').addEventListener('click', async (ev) => {
  if (await tratarAcaoCard(ev)) return;
  const btn = ev.target.closest('.kanban-mais[data-col]');
  if (!btn) return;
  const key = btn.dataset.col;
  if (colunasExpandidas.has(key)) colunasExpandidas.delete(key); else colunasExpandidas.add(key);
  if (ultimoStatusParaKanban) renderKanban(ultimoStatusParaKanban);
});

function renderInatividade(s) {
  const card = document.getElementById('inatividade-card');
  const board = document.getElementById('inatividade-board');
  const cards = montarCardsInatividade(s);
  document.getElementById('inatividade-card-count').textContent = String(cards.length);
  document.getElementById('inatividade-card-sub').textContent = subtituloCategoria(s, 'inatividade');
  card.style.display = cards.length ? '' : 'none';
  if (!cards.length) { board.innerHTML = ''; return; }

  const key = 'inatividade';
  const expandido = colunasExpandidas.has(key);
  const visiveis = expandido ? cards : cards.slice(0, LIMITE_CARDS_COLUNA);
  const resto = expandido ? 0 : cards.length - visiveis.length;
  board.innerHTML = visiveis.map(kanbanCardHtml).join('') + maisBotaoHtml(key, resto, expandido, cards.length);
}

document.getElementById('inatividade-board').addEventListener('click', async (ev) => {
  if (await tratarAcaoCard(ev)) return;
  const btn = ev.target.closest('.kanban-mais[data-col="inatividade"]');
  if (!btn) return;
  if (colunasExpandidas.has('inatividade')) colunasExpandidas.delete('inatividade'); else colunasExpandidas.add('inatividade');
  if (ultimoStatusParaKanban) renderInatividade(ultimoStatusParaKanban);
});

function renderSemWhatsapp(s) {
  const card = document.getElementById('semwhats-card');
  const board = document.getElementById('sem-whatsapp-board');
  const semTelefone = s.semTelefonePrevia || [];
  document.getElementById('semwhats-card-count').textContent = String(semTelefone.length);
  card.style.display = semTelefone.length ? '' : 'none';
  if (!semTelefone.length) { board.innerHTML = ''; return; }

  const key = 'semwhats';
  const expandido = colunasExpandidas.has(key);
  const visiveis = expandido ? semTelefone : semTelefone.slice(0, LIMITE_LINHAS_SEM_WHATSAPP);
  const resto = expandido ? 0 : semTelefone.length - visiveis.length;
  board.innerHTML = \`
    <p class="semwhats-intro">Essas pessoas não têm botão de envio até ter o WhatsApp cadastrado.</p>
    <button type="button" class="kanban-mais" style="text-align:left;padding:0 0 0.5rem" data-action="copiar-semwhats">📋 Copiar lista de nomes</button>
    <div class="semwhats-rows">
      \${visiveis.map((d) => {
        const totalPend = (d.agendamentos?.length || 0) + (d.propostas?.length || 0) + (d.funil?.length || 0) + (d.campanhas?.length || 0) + (d.lembretes?.length || 0) + (d.diasSemAtividade ? 1 : 0);
        return \`
        <div class="semwhats-row">
          <span class="semwhats-nome">\${d.nome}</span>
          <span class="semwhats-right">
            <span class="semwhats-pend">\${totalPend} pend.</span>
            <a class="semwhats-cadastrar" href="\${adminLink(d.email)}" target="_blank" rel="noopener">Cadastrar</a>
          </span>
        </div>
      \`;
      }).join('')}
      \${maisBotaoHtml(key, resto, expandido, semTelefone.length)}
    </div>
  \`;
}

document.getElementById('semwhats-card').addEventListener('click', async (ev) => {
  const btnCopiar = ev.target.closest('[data-action="copiar-semwhats"]');
  if (btnCopiar) {
    const nomes = (ultimoStatusParaKanban?.semTelefonePrevia || []).map((d) => d.nome);
    const texto = nomes.join('\\n');
    const textoOriginal = btnCopiar.textContent;
    try {
      await navigator.clipboard.writeText(texto);
      btnCopiar.textContent = '✓ Copiado!';
    } catch (e) {
      btnCopiar.textContent = 'Não consegui copiar — copie manualmente';
    }
    setTimeout(() => { btnCopiar.textContent = textoOriginal; }, 2000);
    return;
  }
  const btn = ev.target.closest('.kanban-mais[data-col="semwhats"]');
  if (!btn) return;
  if (colunasExpandidas.has('semwhats')) colunasExpandidas.delete('semwhats'); else colunasExpandidas.add('semwhats');
  if (ultimoStatusParaKanban) renderSemWhatsapp(ultimoStatusParaKanban);
});

function renderTeste(s) {
  const card = document.getElementById('teste-card');
  const board = document.getElementById('teste-board');
  const t = s.testePendente;
  card.style.display = t ? '' : 'none';
  if (!t) { board.innerHTML = ''; return; }
  board.innerHTML = \`
    <div class="semwhats-row">
      <span class="semwhats-nome">\${t.nome}<br><span class="kanban-card-fone">\${t.telefone}</span></span>
      <span class="semwhats-right">
        <button type="button" class="btn-zap-sm" data-action="confirmar-teste" data-texto="\${escapeAttr(t.texto)}">📋 Copiar</button>
      </span>
    </div>
  \`;
}

document.getElementById('teste-board').addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-action="confirmar-teste"]');
  if (!btn) return;
  try { await navigator.clipboard.writeText(btn.dataset.texto); } catch (e) { alert('Não consegui copiar — copie manualmente.'); return; }
  fetch('/marcar-teste-enviado', { method: 'POST' }).catch(() => {}).finally(atualizar);
});

function renderResumoDiario(s) {
  const card = document.getElementById('resumo-card');
  const board = document.getElementById('resumo-board');
  const r = s.resumoPrevia;
  const total = r ? r.gerentes.length : 0;
  document.getElementById('resumo-card-count').textContent = String(total);
  card.style.display = total ? '' : 'none';
  if (!total) { board.innerHTML = ''; return; }

  board.innerHTML = \`
    \${r.pausado ? '<p class="semwhats-intro">⏸️ Resumo diário pausado em Admin &gt; Configurações.</p>' : ''}
    \${r.gerentes.map((g) => linhaResumo(g, 'gerente')).join('')}
  \`;
}

// Compartilhada pelo resumo de gerentes e pelos cards fixados (manutenção).
function linhaResumo(p, tipo) {
  return \`
    <div class="semwhats-row">
      <span class="semwhats-nome">\${p.nome}<br><span class="kanban-card-fone">\${p.telefone}</span></span>
      <span class="semwhats-right">
        \${p.enviadoHoje
          ? '<span class="semwhats-pend" style="background:#dcfce7;color:#166534">✓ marcado como enviado</span><button type="button" class="btn-desfazer" data-action="desfazer-resumo" data-telefone="' + p.telefone + '">desfazer</button>'
          : '<button type="button" class="btn-zap-sm" data-action="marcar-resumo" data-tipo="' + tipo + '" data-telefone="' + escapeAttr(p.telefone) + '" data-nome="' + escapeAttr(p.nome) + '" data-texto="' + escapeAttr(p.texto) + '">📋 Copiar</button>'}
      </span>
    </div>\`;
}

async function tratarAcaoResumo(ev) {
  const btnCopiar = ev.target.closest('[data-action="marcar-resumo"]');
  if (btnCopiar) {
    const { telefone, nome, tipo, texto } = btnCopiar.dataset;
    try { await navigator.clipboard.writeText(texto); } catch (e) { alert('Não consegui copiar — copie manualmente.'); return; }
    fetch('/marcar-resumo-enviado', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telefone, nome, tipo }) })
      .catch(() => {}).finally(atualizar);
    return;
  }
  const btnDesfazer = ev.target.closest('[data-action="desfazer-resumo"]');
  if (btnDesfazer) {
    fetch('/desmarcar-resumo-enviado', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telefone: btnDesfazer.dataset.telefone }) })
      .catch(() => {}).finally(atualizar);
  }
}
document.getElementById('resumo-board').addEventListener('click', tratarAcaoResumo);
document.getElementById('fixados-board').addEventListener('click', tratarAcaoResumo);

// Manutenção (Open/Close) ganhou card próprio, fixado no topo — antes
// ficava junto do resumo de gerentes, mas é um recurso bem mais usado no
// dia a dia (pedido explícito: não rolar a tela pra achar).
function renderFixados(s) {
  const card = document.getElementById('fixados-card');
  const board = document.getElementById('fixados-board');
  const lista = (s.resumoPrevia && s.resumoPrevia.manutencao) || [];
  card.style.display = lista.length ? '' : 'none';
  if (!lista.length) { board.innerHTML = ''; return; }
  board.innerHTML = lista.map((p) => \`
    <div class="pin-card">
      <div class="avatar">\${iniciais(p.nome)}</div>
      <div>
        <div class="pin-label">Manutenção Open/Close</div>
        <div class="pin-nome">\${p.nome}</div>
        <div class="kanban-card-fone">\${p.telefone}</div>
      </div>
      <div class="pin-right">\${linhaResumoAcao(p, 'manutencao')}</div>
    </div>
  \`).join('');
}
function linhaResumoAcao(p, tipo) {
  return p.enviadoHoje
    ? '<span class="semwhats-pend" style="background:#dcfce7;color:#166534">✓ marcado como enviado</span><button type="button" class="btn-desfazer" data-action="desfazer-resumo" data-telefone="' + p.telefone + '">desfazer</button>'
    : '<button type="button" class="btn-zap-sm" data-action="marcar-resumo" data-tipo="' + tipo + '" data-telefone="' + escapeAttr(p.telefone) + '" data-nome="' + escapeAttr(p.nome) + '" data-texto="' + escapeAttr(p.texto) + '">📋 Copiar</button>';
}

// Anel + chips de progresso — conta cada (pessoa, categoria) com telefone
// como "1 pendência", em todas as seções (kanban, inatividade, resumo).
const PROGRESS_CIRC = 2 * Math.PI * 22;
function calcularProgresso(s) {
  let total = 0, feitas = 0;
  const pendentesPorCategoria = {};
  montarColunasKanban(s).forEach((c) => {
    let pend = 0;
    c.cards.forEach((card) => {
      if (!card.temTelefone) return;
      total++;
      if (card.jaEnviadoHoje) feitas++; else pend++;
    });
    if (pend) pendentesPorCategoria[c.key] = { label: c.label, pend };
  });
  montarCardsInatividade(s).forEach((card) => {
    if (!card.temTelefone) return;
    total++;
    if (card.jaEnviadoHoje) feitas++;
  });
  if (s.resumoPrevia) {
    [...s.resumoPrevia.gerentes, ...s.resumoPrevia.manutencao].forEach((p) => {
      total++;
      if (p.enviadoHoje) feitas++;
    });
  }
  return { total, feitas, pendentesPorCategoria };
}
function renderProgresso(s) {
  const { total, feitas, pendentesPorCategoria } = calcularProgresso(s);
  const pct = total ? feitas / total : 0;
  document.getElementById('progress-ring-fill').style.strokeDashoffset = String(PROGRESS_CIRC * (1 - pct));
  document.getElementById('progress-ring-num').textContent = feitas + '/' + total;
  document.getElementById('progress-title').textContent = total
    ? (feitas + ' de ' + total + ' pendências de hoje já copiadas')
    : 'Nada pendente agora';
  document.getElementById('progress-sub').textContent = s.ultimaChecagem ? ('Atualizado às ' + formatHora(s.ultimaChecagem)) : '';
  const chips = Object.values(pendentesPorCategoria);
  document.getElementById('progress-chips').innerHTML = chips.map((c) => '<span class="chip">' + c.label + ' <b>' + c.pend + '</b></span>').join('');
}

const HISTORICO_COLAPSADO_KEY = 'wa-painel-historico-colapsado';
function aplicarColapsoHistorico(colapsado) {
  const lista = document.getElementById('historico-lista');
  const btn = document.getElementById('btn-toggle-historico');
  if (lista) lista.style.display = colapsado ? 'none' : '';
  if (btn) btn.classList.toggle('collapsed', colapsado);
}
(() => {
  let colapsado = false;
  try { colapsado = localStorage.getItem(HISTORICO_COLAPSADO_KEY) === '1'; } catch (e) {}
  aplicarColapsoHistorico(colapsado);
  const btn = document.getElementById('btn-toggle-historico');
  if (btn) btn.addEventListener('click', () => {
    const agora = document.getElementById('historico-lista').style.display !== 'none';
    aplicarColapsoHistorico(agora);
    try { localStorage.setItem(HISTORICO_COLAPSADO_KEY, agora ? '1' : '0'); } catch (e) {}
  });
})();

function renderHistorico(s) {
  const el = document.getElementById('historico-lista');
  const hist = s.historico || [];
  if (!hist.length) { el.innerHTML = '<p class="vazio">Nenhum envio marcado ainda.</p>'; return; }
  el.innerHTML = hist.map((h) => {
    const icone = h.tipo === 'resumo' ? '📋' : h.tipo === 'teste' ? '🧪' : '✓';
    const detalhe = h.tipo === 'resumo' ? 'resumo diário' : h.tipo === 'teste' ? 'teste' : ((h.pendencias || 0) + ' pendência' + (h.pendencias === 1 ? '' : 's'));
    return \`
    <div class="hist-item">
      <div class="hist-left">
        <span class="hist-icon">\${icone}</span>
        <span class="hist-nome">\${h.nome} <span class="det">· \${detalhe}</span></span>
      </div>
      <span class="hist-quando">\${formatRelativo(h.quando)}</span>
    </div>
  \`;
  }).join('');
}

function formatCountdown(ms) {
  if (ms === null || ms < 0) return '--:--';
  const totalSeg = Math.floor(ms / 1000);
  const m = String(Math.floor(totalSeg / 60)).padStart(2, '0');
  const s = String(totalSeg % 60).padStart(2, '0');
  return m + ':' + s;
}
function tickCountdown() {
  const el = document.getElementById('countdown-num');
  if (!el) return;
  el.textContent = proximaChecagemMs === null ? '--:--' : formatCountdown(proximaChecagemMs - Date.now());
}
setInterval(tickCountdown, 1000);

async function atualizar() {
  try {
    const r = await fetch('/status');
    const s = await r.json();
    proximaChecagemMs = s.proximaChecagemPrevista ? new Date(s.proximaChecagemPrevista).getTime() : null;

    renderBanner(s);
    renderStatusStrip(s);
    renderProgresso(s);
    tickCountdown();
    renderFixados(s);
    renderKanban(s);
    renderHistorico(s);
    renderResumoDiario(s);
    renderInatividade(s);
    renderSemWhatsapp(s);
    renderTeste(s);
  } catch (e) {
    document.getElementById('banner').innerHTML = '<span style="color:#dc2626">Não consegui falar com o robô — ele ainda está rodando?</span>';
  }
}

document.getElementById('btn-verificar').addEventListener('click', async (ev) => {
  ev.target.disabled = true;
  ev.target.textContent = 'Verificando...';
  const fb = document.getElementById('feedback-verificar');
  fb.style.display = 'none';
  try {
    const r = await fetch('/verificar-agora', { method: 'POST' });
    const s = await r.json();
    const n = (s.destinatariosPrevia || []).length;
    const semTel = (s.semTelefonePrevia || []).length;
    fb.textContent = '✓ Verificado agora · ' + n + (n === 1 ? ' pendência encontrada' : ' pendências encontradas')
        + (semTel ? (' · ⚠️ ' + semTel + ' sem WhatsApp cadastrado') : '');
    fb.style.display = 'block';
  } catch (e) {}
  await atualizar();
  ev.target.disabled = false;
  ev.target.textContent = '🔍 Verificar agora';
});
document.getElementById('btn-parar').addEventListener('click', async () => {
  if (!confirm('Parar o robô agora? Pra ligar de novo, use o atalho/iniciar.bat.')) return;
  await fetch('/parar', { method: 'POST' }).catch(() => {});
  document.getElementById('banner').innerHTML = 'Robô parado. Pode fechar esta aba.';
});
atualizar();
setInterval(atualizar, 4000);
</script>
</body>
</html>`;
}

// Corpo JSON de um POST — o servidor é um http puro, sem body-parser. Nunca
// rejeita: corpo ausente/inválido vira {} e quem chamar trata o campo
// faltando.
function lerCorpoJson(req) {
    return new Promise((resolve) => {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
            try { resolve(JSON.parse(body || '{}')); } catch { resolve({}); }
        });
    });
}

function iniciarPainel() {
    const server = createServer(async (req, res) => {
        if (req.method === 'GET' && req.url === '/') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(paginaPainel());
            return;
        }
        if (req.method === 'GET' && req.url === '/status') {
            atualizarContadoresHistorico();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(painelStatus));
            return;
        }
        if (req.method === 'POST' && req.url === '/verificar-agora') {
            try {
                await atualizarPrevia();
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(painelStatus));
            } catch (err) {
                painelStatus.ultimoErro = err.message;
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ...painelStatus, erroChecagem: err.message }));
            }
            return;
        }
        if (req.method === 'POST' && req.url === '/marcar-enviado') {
            try {
                const { telefone, categoria, nome, pendencias } = await lerCorpoJson(req);
                if (!telefone) throw new Error('telefone obrigatório.');
                if (!categoria || !CATEGORIAS_PENDENCIA.includes(categoria)) throw new Error('categoria inválida.');
                marcarEnviadosHoje(categoria, [telefone]);
                registrarHistorico({ nome: nome || '', telefone, categoria, tipo: 'pendencia', pendencias: Number(pendencias) || 0, quando: new Date().toISOString() });
                await atualizarPrevia();
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(painelStatus));
            } catch (err) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ status: 'error', message: err.message }));
            }
            return;
        }
        if (req.method === 'POST' && req.url === '/desmarcar-enviado') {
            try {
                const { telefone, categoria } = await lerCorpoJson(req);
                if (!telefone) throw new Error('telefone obrigatório.');
                if (!categoria || !CATEGORIAS_PENDENCIA.includes(categoria)) throw new Error('categoria inválida.');
                desmarcarEnviadoHoje(categoria, telefone);
                await atualizarPrevia();
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(painelStatus));
            } catch (err) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ status: 'error', message: err.message }));
            }
            return;
        }
        if (req.method === 'POST' && req.url === '/marcar-resumo-enviado') {
            try {
                const { telefone, nome, tipo } = await lerCorpoJson(req);
                if (!telefone) throw new Error('telefone obrigatório.');
                marcarResumosEnviadosHoje([telefone]);
                registrarHistorico({ nome: nome || '', telefone, tipo: 'resumo', categoriaResumo: tipo || '', quando: new Date().toISOString() });
                await atualizarResumoPrevia();
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(painelStatus));
            } catch (err) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ status: 'error', message: err.message }));
            }
            return;
        }
        if (req.method === 'POST' && req.url === '/desmarcar-resumo-enviado') {
            try {
                const { telefone } = await lerCorpoJson(req);
                if (!telefone) throw new Error('telefone obrigatório.');
                desmarcarResumoEnviadoHoje(telefone);
                await atualizarResumoPrevia();
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(painelStatus));
            } catch (err) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ status: 'error', message: err.message }));
            }
            return;
        }
        if (req.method === 'POST' && req.url === '/marcar-teste-enviado') {
            try {
                if (painelStatus.testePendente) {
                    registrarHistorico({ nome: painelStatus.testePendente.nome, telefone: painelStatus.testePendente.telefone, tipo: 'teste', quando: new Date().toISOString() });
                    const estado = lerEstado();
                    estado.ultimoTesteProcessado = painelStatus.testePendente.quando;
                    salvarEstado(estado);
                    painelStatus.testePendente = null;
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(painelStatus));
            } catch (err) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ status: 'error', message: err.message }));
            }
            return;
        }
        if (req.method === 'POST' && req.url === '/pausar-pessoa') {
            try {
                const { telefone, nome } = await lerCorpoJson(req);
                if (!telefone) throw new Error('telefone obrigatório.');
                pausarPessoa(telefone, nome, 24);
                await atualizarPrevia();
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(painelStatus));
            } catch (err) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ status: 'error', message: err.message }));
            }
            return;
        }
        if (req.method === 'POST' && req.url === '/reativar-pessoa') {
            try {
                const { telefone } = await lerCorpoJson(req);
                if (!telefone) throw new Error('telefone obrigatório.');
                reativarPessoa(telefone);
                await atualizarPrevia();
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(painelStatus));
            } catch (err) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ status: 'error', message: err.message }));
            }
            return;
        }
        if (req.method === 'POST' && req.url === '/parar') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ status: 'ok' }));
            console.log('Parando a pedido do painel...');
            try { if (existsSync(PID_FILE)) writeFileSync(PID_FILE, ''); } catch { /* não crítico */ }
            setTimeout(() => process.exit(0), 300);
            return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Não encontrado.');
    });
    server.listen(PORTA_PAINEL, () => {
        console.log(`Painel em http://localhost:${PORTA_PAINEL}`);
    });
}

let checagemEmAndamento = false;
const checar = async () => {
    if (checagemEmAndamento) { console.log('Atualização anterior ainda em andamento — pulando esta.'); return; }
    checagemEmAndamento = true;
    try {
        await atualizarPrevia();
    } catch (err) {
        painelStatus.ultimoErro = err.message;
        console.error('Falha ao buscar pendências:', err.message);
    } finally {
        checagemEmAndamento = false;
    }
};

iniciarPainel();
checar(); // primeira atualização já na subida, sem esperar o 1º intervalo
setInterval(checar, INTERVALO_CHECAGEM_MIN * 60 * 1000);
