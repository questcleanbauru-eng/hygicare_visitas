// Manual do app — tela de consulta pra toda a equipe (menu ☰ → Manual do
// app). Conteúdo fixo, sem leitura da planilha: abre na hora e funciona sem
// internet. Quando uma função mudar, atualizar o texto aqui junto.

import { renderBreadcrumb } from '../utils/ui.js';
import { escapeHtml } from '../utils/format.js';

const b = (t) => `<b>${t}</b>`;
const tabela = (cab, linhas) => `<div class="man-tabela-wrap"><table class="man-tabela"><thead><tr>${cab.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${linhas.map((l) => `<tr>${l.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const lista = (itens, ordenada) => `<${ordenada ? 'ol' : 'ul'}>${itens.map((i) => `<li>${i}</li>`).join('')}</${ordenada ? 'ol' : 'ul'}>`;

const SECOES = [
    {
        id: 'o-que-e', icone: '📱', titulo: 'O que é o app',
        html: `<p>O App de Visitas é onde a equipe comercial e técnica da Hygicare registra o trabalho com os clientes: visitas, retornos, propostas, oportunidades do Funil, contratos e manutenções. Tudo fica salvo na planilha da empresa, e cada pessoa vê o que o seu perfil permite.</p>
        ${tabela(['Perfil', 'O que vê'], [
            ['Vendedor', 'Os próprios clientes, visitas, propostas e retornos'],
            ['Gerente', 'Os registros da equipe dele'],
            ['Admin', 'Tudo, mais a tela Admin (usuários, listas e configurações)']
        ])}
        <p>O app funciona no celular e no computador. No celular, ele pode ser instalado na tela inicial como um aplicativo.</p>`
    },
    {
        id: 'entrar', icone: '🔑', titulo: 'Como entrar',
        html: `<p>O jeito mais rápido de entrar é com o ${b('PIN de 4 dígitos')}: digite o e-mail (ou toque em “Prefere entrar com o nome?”) e os 4 números.</p>
        ${lista([
            `${b('Primeira vez ou sem PIN:')} toque em “Ainda não tem PIN? Entrar com e-mail e senha”. Depois de entrar, o app oferece criar o PIN.`,
            `${b('Esqueceu a senha:')} use “Esqueci minha senha” na tela de entrar ou fale com o administrador.`,
            `${b('Sair:')} menu ☰ → Sair.`
        ])}
        <h4>Instalar no celular</h4>
        <p>Na tela inicial do app aparece o aviso ${b('Instalar app')}. Ele coloca o ícone da Hygicare na tela do celular, e o app abre em tela cheia, como um aplicativo comum.</p>
        <h4>Notificações no celular</h4>
        <p>Toque em ${b('Ativar notificações')} quando o app pedir. Assim chegam no celular os avisos de retorno do dia (de manhã), lembretes e mensagens da equipe.</p>
        <h4>Modo escuro</h4>
        <p>Menu ☰ → ${b('Modo escuro')}. A escolha fica salva no aparelho; para voltar, toque em ${b('Modo claro')}.</p>`
    },
    {
        id: 'inicio', icone: '🏠', titulo: 'Início',
        html: `<p>O Início resume o seu dia e leva às telas mais usadas.</p>
        ${lista([
            `${b('Seu dia:')} visitas de hoje, próximos retornos agendados e retornos vencidos. Toque num número para abrir a lista.`,
            `${b('Sequência de dias 🔥:')} aparece quando você registra visita em 2 ou mais dias úteis seguidos.`,
            `${b('Registrar visita')} (cliente da carteira) e ${b('Nova prospecção')} (cliente novo).`,
            `${b('Acessar:')} atalhos para Visitas, Agenda, Lembretes, Propostas, Funil, Contratos, Manutenção e as demais telas liberadas para o seu perfil.`
        ])}
        <h4>Barra do topo</h4>
        ${tabela(['Ícone', 'Para que serve'], [
            ['☰', 'Menu com todas as telas, Manual do app, Modo escuro e Sair'],
            ['vXXX', 'Versão do app instalada'],
            ['↻', 'Atualiza os dados da tela'],
            ['🔍', 'Busca rápida'],
            ['🔔', 'Notificações e pendências']
        ])}
        <h4>Busca rápida</h4>
        <p>A lupa procura de uma vez em clientes, visitas, propostas, Funil, contratos e manutenções, e também em ações como “Nova visita” ou “Agenda”. Não precisa acento nem maiúscula. Sem digitar nada, ela mostra atalhos e os clientes que você visitou por último.</p>`
    },
    {
        id: 'visita', icone: '📝', titulo: 'Registrar visita',
        html: `<p>Registre cada visita logo depois de sair do cliente; leva menos de um minuto.</p>
        ${lista([
            `No Início, toque em ${b('Registrar visita')} (cliente da carteira) ou ${b('Nova prospecção')} (cliente ainda sem cadastro).`,
            `Em ${b('Prospecção')}, marque “Sim” só para cliente novo, sem cadastro.`,
            `Escolha o ${b('Cliente cadastrado')} pela busca, ou preencha Cliente, Cidade e Contato no caso de prospecção.`,
            `Confira ${b('Data')} e ${b('Horário')}, escolha o ${b('Tipo da visita')} e a ${b('Marca/linha de interesse')}.`,
            `Escreva a ${b('Observação')}. O botão 🎤 ${b('Ditar')} aparece quando o celular aceita ditado: fale e o texto é escrito sozinho.`,
            `Se teve gasto, marque ${b('Teve despesas')} e o valor (quem tem essa permissão). Em várias visitas no mesmo dia, lance a despesa em só uma delas.`,
            `Toque em ${b('Salvar visita')}.`
        ], true)}
        <p>Depois de salvar, o app pergunta se quer ${b('agendar o retorno')}. Para avisar alguém da equipe sobre a visita, use o campo Notificar usuário(s) antes de salvar. Campos com * são obrigatórios; se faltar algum, o campo treme e mostra o que falta.</p>
        <h4>Ver e corrigir visitas</h4>
        <p>A tela ${b('Visitas')} lista o histórico, com filtros por período, cliente, tipo e vendedor. Toque numa visita para ver os detalhes; o menu ⋯ tem Editar e Excluir. Excluir pede confirmação e não pode ser desfeito.</p>`
    },
    {
        id: 'agenda', icone: '📅', titulo: 'Agenda e retornos',
        html: `<p>A Agenda mostra o mês em calendário, com uma bolinha colorida para cada tipo de registro: visita, proposta, Funil, retorno, retorno vencido, manutenção e confirmação de contrato. Toque num dia para ver a lista dele; os filtros no topo escondem os tipos que você não quer ver.</p>
        <h4>Agendar um retorno</h4>
        ${lista([
            `Depois de salvar uma visita, ou pelo botão ${b('+ Agendar')} na Agenda.`,
            `No detalhe de uma proposta ou oportunidade do Funil, pelo botão ${b('Agendar retorno')}.`,
            'Na escolha da data há atalhos (Hoje, Amanhã, +7, +15, +30 dias, Fim do mês) e um calendário. Embaixo aparece a confirmação, por exemplo “Retorno em segunda, 28/12 · daqui a 8 dias”.'
        ])}
        <h4>Concluir ou mudar a data</h4>
        ${tabela(['Ação', 'Botão', 'Gesto no celular'], [
            ['Concluir o retorno', '✅ Concluído', 'Deslizar o cartão para a direita'],
            ['Mudar a data', '📅 Mudar data', 'Deslizar o cartão para a esquerda']
        ])}
        <p>O gesto só vale se o cartão passar de cerca de 40% da largura. Ao concluir, o app pergunta se quer registrar a visita. Quando o último retorno do dia é concluído, aparece a comemoração ✨ Dia completo.</p>
        <h4>Rota do dia</h4>
        <p>No dia de hoje, se houver retornos pendentes, aparece o cartão ${b('🗺️ Rota do dia')} com as paradas em ordem. ${b('Abrir no Maps')} monta a rota no Google Maps saindo de onde você está (até 10 paradas).</p>`
    },
    {
        id: 'propostas', icone: '📄', titulo: 'Propostas e Funil',
        html: `<h4>Propostas</h4>
        <p>Cada proposta enviada a um cliente fica registrada com cliente, marca (foco), produtos, valores, data limite e status. A lista mostra as propostas por mês, com busca e filtros; use ${b('Carregar mais')} para ver as mais antigas.</p>
        ${tabela(['Status', 'Cor do selo', 'Quando usar'], [
            ['Aguardando', 'Amarelo', 'Esperando retorno do cliente'],
            ['Enviada', 'Azul', 'Enviada, esperando o cliente'],
            ['Em negociação', 'Amarelo', 'Cliente respondeu, em conversa'],
            ['Ganhamos', 'Verde', 'Fechou 🎉'],
            ['Perdido', 'Vermelho', 'Não fechou']
        ])}
        ${lista([
            `${b('Trocar o status:')} no detalhe da proposta, toque no selo de status. Aparece o aviso “Status alterado” com o botão ${b('Desfazer')} por alguns segundos.`,
            `${b('Linha do tempo:')} no detalhe, mostra o histórico de anotações da proposta, com data.`,
            `${b('Ganhamos:')} marcar uma proposta como Ganhamos solta confetes na tela.`,
            `${b('Agendar retorno')} e ${b('Editar')} ficam no detalhe; Excluir fica no menu ⋯ e pede confirmação.`
        ])}
        <h4>Funil</h4>
        <p>O Funil acompanha oportunidades de venda desde o primeiro contato, antes mesmo de existir proposta. Cada oportunidade passa pelas etapas Identificar, Proposta, Negociar e Concluído (ou Perdido / Retomar). A busca procura por cliente, cidade, foco, vendedor e comentários. No detalhe dá para trocar a etapa (também com Desfazer), comentar e agendar retorno.</p>`
    },
    {
        id: 'telas', icone: '🗂️', titulo: 'Outras telas',
        html: `<p>Todas ficam no menu ☰. Algumas só aparecem para quem tem permissão.</p>
        ${tabela(['Tela', 'O que faz', 'Quem vê'], [
            [b('Contratos'), 'Lista os contratos com o total em aberto. No detalhe: anexos (abrir o PDF do contrato), renovações, Encerrar contrato (pede data e motivo, com confirmação) e Retomar contrato.', 'Conforme permissão'],
            [b('Manutenção'), 'Relatórios de manutenção e Relatório SPSP, a partir de modelos. O relatório pode ser assinado na tela e compartilhado.', 'Conforme permissão'],
            [b('Lembretes'), 'Avisos recorrentes (diário, semanal, mensal ou anual) para o time administrativo, enviados pelo WhatsApp.', 'Conforme permissão'],
            [b('Relatório'), 'Resumo de visitas e propostas do período, por vendedor. Baixa em PDF (pode escolher a gerência) ou Excel.', 'Conforme permissão'],
            [b('Cliente 360°'), 'Histórico completo de um cliente: visitas, propostas, Funil e contratos. Abre pelo botão 👤 Cliente 360° no detalhe de uma proposta, oportunidade ou contrato.', 'Todos'],
            [b('Radar'), 'Encontra empresas por cidade para prospectar.', 'Quem tem acesso liberado'],
            [b('Campanhas'), 'Pedido de atualização de dados de clientes para um vendedor. O vendedor recebe o pedido e preenche pelo app.', 'Admin e gerente criam'],
            [b('Admin'), 'Usuários, permissões e configurações do app.', 'Só admin']
        ])}
        <p>Se uma tela que você usa sumiu do menu, peça ao administrador para conferir suas permissões.</p>`
    },
    {
        id: 'notificacoes', icone: '🔔', titulo: 'Notificações',
        html: `<p>O sino 🔔 no topo abre suas pendências; o número vermelho mostra quantas há. O sino balança quando chega algo novo.</p>
        ${tabela(['Aba', 'O que mostra'], [
            ['Vencidas', 'Retornos com data já passada'],
            ['Hoje', 'Retornos marcados para hoje'],
            ['Próximas', 'Retornos dos próximos dias'],
            ['Avisos', 'Mensagens da equipe e do sistema'],
            ['Atenção', 'Propostas paradas e clientes sem visita']
        ])}
        <h4>Aba Atenção</h4>
        ${lista([
            `${b('Propostas paradas:')} propostas em aberto (Aguardando, Enviada ou Em negociação) sem atualização há mais de 15 dias. Propostas Ganhamos ou Perdido não entram.`,
            `${b('Clientes sem visita:')} clientes sem visita há mais de 60 dias. O vendedor vê os seus; gerente e admin veem os da equipe.`,
            'Cada quadro tem uma setinha para recolher, e o app lembra a escolha.'
        ])}`
    },
    {
        id: 'offline', icone: '📶', titulo: 'Sem internet e atualizações',
        html: `<h4>Sem internet</h4>
        <p>O app continua funcionando sem sinal. O que você salvar fica guardado no celular e aparece a pílula amarela ${b('N envios aguardando internet')}. Quando a conexão volta, o app envia sozinho e a pílula fica verde: ${b('✓ Tudo enviado')}. Não feche o app nem saia da conta enquanto houver envios pendentes.</p>
        <h4>Atualizar os dados</h4>
        <p>Toque em ↻ no topo, ou puxe a tela para baixo no celular (puxar para atualizar).</p>
        <h4>Atualizar o app</h4>
        <p>A versão instalada aparece no topo, ao lado do nome (vXXX). Quando sai uma versão nova, basta ${b('fechar o app por completo e abrir de novo')}. Se a equipe avisar de uma versão nova e o número não mudou, repita o fechar e abrir.</p>`
    },
    {
        id: 'faq', icone: '❓', titulo: 'Perguntas frequentes',
        html: [
            ['Esqueci meu PIN. E agora?', 'Entre com e-mail e senha (“Ainda não tem PIN?”) e crie um PIN novo. Se também esqueceu a senha, use “Esqueci minha senha” ou fale com o administrador.'],
            ['Registrei a visita sem internet. Ela foi salva?', 'Sim, fica guardada no celular. A pílula amarela mostra quantos envios faltam; quando a internet volta, tudo é enviado e aparece “✓ Tudo enviado”.'],
            ['Apareceu “Limite de requisições” ou a tela demorou.', 'O app tenta de novo sozinho. Espere alguns segundos e toque em ↻.'],
            ['Marquei o status errado numa proposta.', `Toque em ${b('Desfazer')} no aviso que aparece logo depois. Se o aviso já sumiu, abra a proposta e escolha o status certo.`],
            ['Concluí um retorno sem querer.', 'Abra a Agenda e agende o retorno de novo com a data certa.'],
            ['Não estou recebendo as notificações no celular.', 'Verifique se tocou em Ativar notificações e se o celular permite notificações do app (ou do navegador, se não instalou o app).'],
            ['Uma tela sumiu do menu.', 'As telas dependem do seu perfil e das permissões. Peça ao administrador para conferir.'],
            ['Como sei se estou na versão mais nova?', 'Olhe o número ao lado do nome no topo (vXXX). Para atualizar, feche o app por completo e abra de novo.'],
            ['Encontrei um erro ou tenho uma sugestão.', 'Avise o administrador do app com um print da tela e o número da versão.']
        ].map(([p, r]) => `<p class="man-faq"><b>${p}</b><br>${r}</p>`).join('')
    }
];

const PROTECAO_HTML = `<p>O app guarda informações de clientes e do trabalho da equipe. Veja o que é guardado, onde fica e como o acesso é protegido.</p>
        <h4>Quais dados o app guarda</h4>
        ${lista([
            `${b('Clientes:')} nome, cidade, contato e área de atuação.`,
            `${b('Trabalho da equipe:')} visitas, retornos, propostas, Funil, contratos, manutenções e lembretes.`,
            `${b('Anexos:')} arquivos de contratos e de comodatos.`,
            `${b('Usuários:')} nome, e-mail, perfil e permissões de quem usa o app.`
        ])}
        <p>O app ${b('não pega a localização')} do celular e não acessa fotos, contatos ou outros dados do aparelho. O microfone só é usado quando você toca em 🎤 Ditar.</p>
        <h4>Onde os dados ficam</h4>
        ${lista([
            'Os registros ficam na planilha Google da empresa, e os anexos numa pasta do Google Drive da empresa.',
            'A comunicação entre o app e o servidor é criptografada (https).',
            'No celular fica uma cópia dos dados que você pode ver, para o app abrir rápido e funcionar sem internet. Ao tocar em Sair, o app apaga do aparelho o seu acesso e a cópia das principais listas (visitas, propostas e Funil).'
        ])}
        <h4>Quem pode ver e mudar</h4>
        ${lista([
            'Cada pessoa vê só o que o perfil e as permissões dela liberam (veja “O que é o app” no Manual do app). A conferência é feita no servidor, não só na tela.',
            'Só o administrador cria usuários e muda perfis e permissões.',
            'Criações, alterações e exclusões ficam registradas com quem fez, data e hora.'
        ])}
        <h4>Senha, PIN e sessão</h4>
        ${lista([
            'A senha e o PIN são guardados criptografados. Ninguém consegue ver a sua senha ou o seu PIN, nem o administrador.',
            'Depois de 5 tentativas erradas, o PIN ou a senha ficam bloqueados por 15 minutos.',
            'Por padrão, a sessão expira depois de 8 horas, e é preciso entrar de novo.'
        ])}
        <h4>A sua parte</h4>
        ${lista([
            'Não passe a sua senha nem o seu PIN para ninguém, e não use o acesso de outra pessoa.',
            'Use bloqueio de tela (senha, digital ou rosto) no celular.',
            'Em computador ou celular de outra pessoa, toque em Sair ao terminar.',
            'Não tire print de dados de clientes para mandar fora da empresa.',
            `Perdeu o celular ou acha que alguém sabe a sua senha? ${b('Avise o administrador na hora')} para trocar a senha e o PIN.`
        ])}`;

const semAcento = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function renderManualPage(options = {}) {
    const main = document.getElementById('main-content');
    const abrir = options.secao || '';
    main.innerHTML = `
        ${renderBreadcrumb([{ label: 'Início', page: 'dashboard' }, { label: 'Manual do app' }])}
        <div class="page-header">
            <div class="page-header-title-group">
                <span class="page-header-icon man-icone" aria-hidden="true">📖</span>
                <div>
                    <h2>Manual do app</h2>
                    <p class="page-subtitle">Como usar cada tela do App de Visitas</p>
                </div>
            </div>
        </div>
        <input type="search" class="man-busca" id="man-busca" placeholder="Procurar no manual (ex.: PIN, retorno, sem internet)" aria-label="Procurar no manual" autocomplete="off">
        <div class="man-lista" id="man-lista">
            ${SECOES.map((s) => `
            <details class="man-sec" id="man-${s.id}" ${s.id === abrir ? 'open' : ''}>
                <summary><span class="man-sec-ic" aria-hidden="true">${s.icone}</span><span>${escapeHtml(s.titulo)}</span><span class="man-seta" aria-hidden="true">›</span></summary>
                <div class="man-corpo">${s.html}</div>
            </details>`).join('')}
            <p class="man-vazio" id="man-vazio" hidden>Nada encontrado. Tente outra palavra.</p>
        </div>`;

    const secs = [...main.querySelectorAll('.man-sec')];
    const textos = secs.map((d) => semAcento(d.textContent));
    main.querySelector('#man-busca').addEventListener('input', (e) => {
        const q = semAcento(e.target.value.trim());
        let achou = 0;
        secs.forEach((d, i) => {
            const ok = !q || textos[i].includes(q);
            d.hidden = !ok;
            if (ok) achou += 1;
            if (q) d.open = ok;
        });
        main.querySelector('#man-vazio').hidden = achou > 0;
    });

    if (abrir) main.querySelector(`#man-${abrir}`)?.scrollIntoView({ block: 'start' });
}

// Proteção de dados — tela própria (menu ☰, logo abaixo do Manual do app).
export function renderProtecaoDadosPage() {
    const main = document.getElementById('main-content');
    main.innerHTML = `
        ${renderBreadcrumb([{ label: 'Início', page: 'dashboard' }, { label: 'Proteção de dados' }])}
        <div class="page-header">
            <div class="page-header-title-group">
                <span class="page-header-icon man-icone man-icone-prot" aria-hidden="true">🔒</span>
                <div>
                    <h2>Proteção de dados</h2>
                    <p class="page-subtitle">O que o app guarda e como protege as informações</p>
                </div>
            </div>
        </div>
        <div class="man-sec man-pagina"><div class="man-corpo">${PROTECAO_HTML}</div></div>`;
}
