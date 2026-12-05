import { getSheetObjects, appendRow, updateCell, sheetExists, createSheet, withCache, clearCacheKeys } from '../sheets.js';
import { ensureAdmin, verifyUser, filterByUser, isDateWithinLastDays, isConfigOn, resolvePermission } from '../common.js';

function defaultEmailConfig() {
    return {
        load_dias: '30',
        permitir_apagar_outros: 'false',
        permitir_criar_proposta_funil: 'false',
        permitir_acesso_radar: 'false',
        // Diferente de permitir_acesso_radar (que só controla se
        // gerente/vendedor pode usar): isso aqui mata o Radar pra TODO
        // MUNDO, inclusive admin — pedido do Bruno, que passou a usar uma
        // ferramenta à parte e não quer mais nem a leitura pesada da aba
        // RadarClientes rodando sozinha a cada carregamento do Início.
        radar_desativado: 'false',
        permitir_editar_manutencao_assinada: 'false',
        // PNG em base64 (data:image/png;base64,...) — cabe numa célula do
        // Sheets (limite de 50.000 caracteres) porque o upload no Admin já
        // redimensiona a imagem antes de gravar.
        logo_empresa: '',
        radar_reserva_meses: '6',
        radar_visita_dias: '7',
        radar_score_segmentos_prioritarios: '',
        radar_score_cidades_prioritarias: '',
        // Geocodificação por empresa é feita por um script à parte (Apps
        // Script, fora do app — ver scripts/radar-geocoding-backfill.gs),
        // não pelo backend. Esses 3 campos são só pra ele reportar
        // progresso/limite aqui, pra aba Configurações do Radar mostrar —
        // o app nunca escreve neles, só lê.
        radar_geocoding_limite_mensal: '50',
        radar_geocoding_usado_mes: '0',
        radar_geocoding_mes_referencia: '',
        manutencao_ativa: 'false',
        manutencao_mensagem: 'Sistema em manutenção. Voltamos em breve.',
        // Nova Visita: quando ligado, deixa escolher até 3 tipos (cria 3
        // visitas). Desligado, só 1 tipo por visita.
        visita_multi_tipo: 'false',
        // Resumo diário (ver api/cron-resumo.js) — por perfil, quem recebe
        // o e-mail + notificação com o resumo do dia anterior. Só Admin
        // ligado por padrão; Gerente/Vendedor já ficam prontos pra ligar.
        resumo_diario_admin: 'true',
        resumo_diario_gerente: 'false',
        resumo_diario_vendedor: 'false',
        // Lembrete de agendamento 7 dias antes (ver api/cron-lembretes.js)
        // — liga/desliga geral (não tem por perfil: vale pra quem quer que
        // seja o dono do agendamento, admin/gerente/vendedor).
        lembrete_agendamento_ativo: 'true',
        // Aviso no DIA do retorno (notificação no celular de manhã, ver
        // api/cron-lembretes.js) — separado do de 7 dias antes.
        lembrete_agendamento_dia_ativo: 'true',
        // Lembrete de seg a sex às 17h pra registrar as visitas do dia (ver
        // api/cron-lembrete-visitas.js) — só vai pra quem ainda não lançou
        // nenhuma visita no dia.
        lembrete_registrar_visitas_ativo: 'true',
        // Lembrete pro admin revisar/atualizar a Base de Clientes (ver
        // lib/handlers/lembreteClientes.js) — a cada 30 dias, não depende
        // de nenhum dado. lembrete_clientes_ultimo_envio (sem default
        // aqui, só existe depois do 1º envio) guarda a data do último
        // envio real, pra saber quando os 30 dias completam.
        lembrete_atualizar_clientes_ativo: 'true',
        // Pausa geral do robô local de WhatsApp (whatsapp-bot/, ver
        // api/pendencias-whatsapp.js) — pra situação tipo "estou de
        // férias, ninguém deve receber cobrança". O robô continua rodando
        // normalmente, só que o endpoint devolve lista vazia enquanto
        // isso estiver ligado.
        whatsapp_pendencias_pausado: 'false',
        // Modo aprovação manual — enquanto ligado, o robô NUNCA manda
        // pendência automaticamente, só continua mostrando tudo no painel
        // (nada fica escondido) pro admin clicar "Agora" em cada card à
        // mão. Pensado pra período de confiança logo após o robô ligar
        // (evita rajada de mensagens assim que reconecta); dá pra desligar
        // de volta pro envio automático quando quiser.
        whatsapp_aprovacao_manual: 'false',
        // Dias da semana do robô de WhatsApp (compartilhado por toda
        // categoria) — o robô local lê isso a cada checagem (não fica só no
        // .env dele), então dá pra ajustar direto pelo Admin sem mexer no
        // computador que roda o robô. 0=domingo...6=sábado (mesmo índice
        // que Date.getDay()).
        whatsapp_dias_semana: '1,2,3,4,5',
        // Cada categoria de pendência manda num horário PRÓPRIO, como
        // mensagem SEPARADA (antes era tudo junto, só um horário) — menos
        // "parede de texto" de uma vez, e dá pra escalonar o dia.
        whatsapp_hora_agendamentos: '08:00',
        whatsapp_hora_propostas: '08:30',
        whatsapp_hora_funil: '09:00',
        whatsapp_hora_campanhas: '09:30',
        whatsapp_hora_inatividade: '10:00',
        whatsapp_hora_contratos: '10:30',
        // Liga/desliga POR categoria — independente da pausa geral acima.
        // Ex.: desligar só "Funil" sem mexer em Agendamentos/Propostas/etc.
        whatsapp_ativo_agendamentos: 'true',
        whatsapp_ativo_propostas: 'true',
        whatsapp_ativo_funil: 'true',
        whatsapp_ativo_campanhas: 'true',
        whatsapp_ativo_inatividade: 'true',
        whatsapp_ativo_contratos: 'true',
        // Dias da semana POR categoria (ex.: Funil só quarta, Proposta só
        // sexta) — por cima do "whatsapp_dias_semana" geral acima, que
        // continua valendo como filtro amplo (ex.: robô não roda fim de
        // semana). Default igual ao geral, então quem não mexer não muda
        // nada do comportamento atual.
        whatsapp_dias_agendamentos: '1,2,3,4,5',
        whatsapp_dias_propostas: '1,2,3,4,5',
        whatsapp_dias_funil: '1,2,3,4,5',
        whatsapp_dias_campanhas: '1,2,3,4,5',
        whatsapp_dias_inatividade: '1,2,3,4,5',
        whatsapp_dias_contratos: '1,2,3,4,5',
        // Quantos dias parada/sem atualização uma Proposta ou Funil precisa
        // ficar pra virar aviso de WhatsApp, quantos dias sem nenhuma
        // visita/prospecção viram o aviso de inatividade, e quantos dias
        // antes do fim um Contrato já entra como "vencendo".
        whatsapp_dias_parado: '30',
        // Chave DIFERENTE de "whatsapp_dias_inatividade" (dias da SEMANA que
        // a categoria manda, linha acima no outro bloco) — tinham o mesmo
        // nome antes (bug real: as duas regravavam a mesma célula, a
        // categoria Inatividade nunca mandava nada porque "diaDaSemana
        // está em [60]?" nunca é verdade).
        whatsapp_limite_inatividade_dias: '60',
        whatsapp_dias_contrato_vencendo: '30',
        // Resumo diário (do dia anterior) por WhatsApp — gerente recebe o do
        // próprio time automaticamente (sem precisar marcar quem); a lista
        // de e-mails abaixo é quem recebe o resumo de manutenção Open/Close
        // da empresa inteira (ex.: Kadu), separado de gerentes/vendedores.
        // Tem horário próprio (antes do resto, pro gerente ver o panorama
        // antes dos avisos individuais do time saírem).
        whatsapp_hora_resumo: '07:30',
        whatsapp_resumo_pausado: 'false',
        whatsapp_resumo_manutencao_emails: ''
    };
}

async function ensureConfigSheet() {
    const exists = await sheetExists('ConfigEmail');
    if (!exists) {
        await createSheet('ConfigEmail');
        await appendRow('ConfigEmail', ['Chave', 'Valor']);
    }
}

export async function readEmailConfig() {
    const defaults = defaultEmailConfig();
    try {
        const exists = await sheetExists('ConfigEmail');
        if (!exists) return defaults;
        const rows = await getSheetObjects('ConfigEmail');
        rows.forEach((row) => {
            if (row.Chave && row.Valor !== undefined && String(row.Valor) !== '') {
                defaults[row.Chave] = String(row.Valor);
            }
        });
    } catch (e) { /* mantém defaults */ }
    return defaults;
}

// Usado por admin.js depois de salvar listas/notificações, pra invalidar o
// cache de formData no cliente (ele compara essa versão com a que já tem).
export async function bumpCacheVersion() {
    try {
        await ensureConfigSheet();
        const rows = await getSheetObjects('ConfigEmail');
        const newVersion = String(Date.now());
        const idx = rows.findIndex((r) => r.Chave === 'cache_version');
        if (idx >= 0) await updateCell('ConfigEmail', idx + 2, 2, newVersion);
        else await appendRow('ConfigEmail', ['cache_version', newVersion]);
    } catch (e) { /* não fatal */ }
}

// Grava (ou atualiza) uma chave solta na aba ConfigEmail — pra estado
// interno simples que não tem campo próprio no Admin (ex.: "quando foi
// o último envio de X"), sem precisar de coluna/aba dedicada.
export async function saveConfigValue(key, value) {
    await ensureConfigSheet();
    const rows = await getSheetObjects('ConfigEmail');
    const idx = rows.findIndex((r) => r.Chave === key);
    if (idx >= 0) await updateCell('ConfigEmail', idx + 2, 2, String(value));
    else await appendRow('ConfigEmail', [key, String(value)]);
}

export async function handleGetEmailConfig(payload) {
    await ensureAdmin(payload.user);
    // Mesma chave que ensureCanDelete/handleGetManutencao já usam — Salvar
    // já invalida ('app_config') na hora, então usar o cache aqui não
    // mostra nada desatualizado pro admin.
    return { status: 'success', data: await withCache('app_config', 600, () => readEmailConfig()) };
}

// Intencionalmente pública (sem verifyUser/ensureAdmin) — precisa ser
// consultável antes do login, pra bloquear quem ainda nem autenticou.
export async function handleGetManutencao() {
    const config = await withCache('app_config', 600, () => readEmailConfig());
    return {
        status: 'success',
        ativa: isConfigOn(config.manutencao_ativa),
        mensagem: config.manutencao_mensagem || 'Sistema em manutenção. Voltamos em breve.'
    };
}

// Admin sempre pode apagar; Gerente/Vendedor so se o admin liberou o toggle
// "permitir_apagar_outros" na tela de admin.
export async function ensureCanDelete(user) {
    const u = await verifyUser(user);
    const config = await withCache('app_config', 600, () => readEmailConfig());
    if (resolvePermission(u.profile, u.permDelete, isConfigOn(config.permitir_apagar_outros))) return u;
    throw new Error('Você não tem permissão para apagar registros.');
}

// Admin sempre pode criar Proposta/Funil; Gerente/Vendedor dependem do
// override individual (Vendedores.PermCriarPropostaFunil) ou, na falta dele,
// do toggle global "permitir_criar_proposta_funil". Visita fica sempre livre
// pra todos (nao passa por aqui).
export async function ensureCanCreateProposalFunil(user) {
    const u = await verifyUser(user);
    const config = await withCache('app_config', 600, () => readEmailConfig());
    if (resolvePermission(u.profile, u.permCriarPropostaFunil, isConfigOn(config.permitir_criar_proposta_funil))) return u;
    throw new Error('Você não tem permissão para criar novas propostas/oportunidades. Fale com o administrador.');
}

// Admin sempre acessa o Radar; Gerente/Vendedor dependem do override
// individual ou do toggle global "permitir_acesso_radar". Mesmo padrão de
// ensureCanCreateProposalFunil.
export async function ensureCanAccessRadar(user) {
    const u = await verifyUser(user);
    const config = await withCache('app_config', 600, () => readEmailConfig());
    if (isConfigOn(config.radar_desativado)) {
        throw new Error('O Radar de Clientes foi desativado pelo administrador.');
    }
    if (!resolvePermission(u.profile, u.permAcessoRadar, isConfigOn(config.permitir_acesso_radar))) {
        throw new Error('Você não tem acesso ao Radar de Clientes. Fale com o administrador.');
    }
    if (String(u.profile || '').trim().toLowerCase() !== 'admin') {
        await ensureRecentVisitActivity(u, config);
    }
    return u;
}

// O Radar é uma ferramenta a mais, não um substituto do trabalho de campo
// já registrado no resto do app — vendedor/gerente só acessa se tiver pelo
// menos 1 visita (qualquer tipo, cliente ativo ou prospecção) registrada
// nos últimos N dias (radar_visita_dias, configurável pelo admin na aba
// Configurações do Radar). Cache curto (60s): rápido o bastante pra não
// bater na planilha a cada clique, curto o bastante pra liberar o acesso
// logo depois de registrar a visita que faltava, sem esperar minutos.
async function ensureRecentVisitActivity(user, config) {
    const dias = parseInt(config.radar_visita_dias || '7', 10) || 7;
    // Mesma chave compartilhada usada por handleGetVisits/handleGetVisitById
    // (visits.js) — antes essa checagem lia a aba Visitas (a maior do app)
    // do zero, numa cache por-usuário própria, TODA vez que qualquer ação do
    // Radar rodava (é chamada em quase todo handler via ensureCanAccessRadar).
    // Com vários vendedores usando o Radar ao mesmo tempo, isso sozinho já
    // estourava a cota de leitura da API do Sheets.
    const rawVisits = await withCache('visitas_sheet_raw', 60, () => getSheetObjects('Visitas'));
    const visits = await filterByUser(rawVisits, user, 'visits');
    // Mesmo critério (radar_visita_dias) usado por handleGetDashboardData pra
    // decidir se mostra o item de nav — se divergissem, dava pra ver o item
    // de nav e mesmo assim cair num erro ao abrir o Radar (ou vice-versa).
    const temVisitaRecente = visits.some((v) => isDateWithinLastDays(v['Data da Visita'], dias));
    if (!temVisitaRecente) {
        throw new Error(`Registre uma visita nos últimos ${dias} dias pra acessar o Radar de Clientes.`);
    }
}

export async function handleGetConfigVersion(payload) {
    await verifyUser(payload.user);
    const config = await withCache('app_config', 600, () => readEmailConfig());
    return { status: 'success', version: config.cache_version || '0' };
}

// Pedido de mensagem de teste pro robô de WhatsApp (whatsapp-bot/) — só
// grava um "recado" na mesma aba de config; quem realmente manda é o
// robô local, que lê isso via api/pendencias-whatsapp.js a cada
// checagem (ou no botão "Verificar agora" do painel dele) e dispara na
// hora, ignorando pausa/janela — é só pra confirmar que a mensagem chega.
export async function handleSolicitarTesteWhatsapp(payload) {
    const user = await ensureAdmin(payload.user);
    const vendedores = await getSheetObjects('Vendedores');
    const meuEmail = String(user.email || '').trim().toLowerCase();
    // targetEmail opcional — admin pode testar o WhatsApp de outro usuário
    // (ex.: conferir se o número cadastrado de alguém está certo), não só
    // o próprio.
    const alvoEmail = String(payload.targetEmail || meuEmail).trim().toLowerCase();
    const linhaAlvo = vendedores.find((v) => String(v.EmailLogin || '').trim().toLowerCase() === alvoEmail);
    const telefone = String(linhaAlvo?.TelefoneWhatsapp || '').trim();
    const nomeAlvo = linhaAlvo?.NomeVendedor || alvoEmail;
    if (!telefone) {
        throw new Error(alvoEmail === meuEmail
            ? 'Cadastre seu WhatsApp em Admin > Usuários antes de testar.'
            : `${nomeAlvo} não tem WhatsApp cadastrado em Admin > Usuários.`);
    }
    await saveConfigValue('whatsapp_teste_pedido', JSON.stringify({
        quando: Date.now(),
        telefone,
        nome: nomeAlvo
    }));
    return { status: 'success', message: `Pedido enviado — o robô local manda assim que checar (ou "Verificar agora" no painel dele) pro WhatsApp de ${nomeAlvo}.` };
}

export async function handleSaveEmailConfig(payload) {
    await ensureAdmin(payload.user);
    const config = payload.config || {};
    await ensureConfigSheet();
    const rows = await getSheetObjects('ConfigEmail');

    for (const key of Object.keys(config)) {
        const idx = rows.findIndex((row) => row.Chave === key);
        if (idx >= 0) await updateCell('ConfigEmail', idx + 2, 2, String(config[key]));
        else await appendRow('ConfigEmail', [key, String(config[key])]);
    }

    clearCacheKeys(['app_config']);
    // Sem isso, quem já tinha o formData em cache local (ex.: o próprio
    // admin, logo depois de subir a logo) só veria a mudança depois que o
    // cache de 600s expirasse — bumpCacheVersion muda o "cache_version" que
    // o cliente confere a cada tela, disparando o refetch na hora.
    await bumpCacheVersion();
    return { status: 'success', message: 'Configuracoes de e-mail salvas.' };
}
