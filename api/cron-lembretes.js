// Disparado 1x por dia pelo Vercel Cron (ver vercel.json, ~7h15) — avisa
// cada vendedor/gerente (notificação + e-mail) sobre agendamentos marcados
// pra daqui a exatamente 7 dias, e (só notificação no celular) sobre os
// retornos marcados pra HOJE. Fora do dispatcher de api/backend.js pelo
// mesmo motivo do cron-resumo: não é ação de usuário, Vercel manda GET com
// Authorization: Bearer $CRON_SECRET.
import { computeLembretesAgendamento, buildLembreteEmailHtml } from '../lib/handlers/lembretesAgendamento.js';
import { readEmailConfig } from '../lib/handlers/config.js';
import { sendPushToVendedor, sendPushOnly } from '../lib/handlers/push.js';
import { sendEmail } from '../lib/email.js';
import { isConfigOn } from '../lib/common.js';

export default async function handler(req, res) {
    if (req.method !== 'GET') {
        res.status(405).json({ status: 'error', message: 'Method not allowed.' });
        return;
    }
    const cronSecret = process.env.CRON_SECRET;
    if (cronSecret) {
        const auth = String(req.headers.authorization || '');
        if (auth !== `Bearer ${cronSecret}`) {
            res.status(401).json({ status: 'error', message: 'Não autorizado.' });
            return;
        }
    }

    try {
        const config = await readEmailConfig();
        const resultado = { status: 'ok', seteDias: null, hoje: null };

        // ── 7 dias antes: e-mail + notificação (como sempre foi) ──
        if (!isConfigOn(config.lembrete_agendamento_ativo)) {
            resultado.seteDias = { enviados: 0, motivo: 'desligado_nas_configuracoes' };
        } else {
            const { dataAlvoLabel, porVendedor } = await computeLembretesAgendamento();
            let enviados = 0;
            for (const dest of porVendedor) {
                if (!dest.email) continue;
                const html = buildLembreteEmailHtml(dest.vendedor, dest.agendamentos, dataAlvoLabel);
                const result = await sendEmail({
                    to: dest.email,
                    subject: `📅 Agendamento em ${dataAlvoLabel}`,
                    html
                });
                if (result.enviado) enviados++;
                // Notificação é um canal independente do e-mail (não uma
                // confirmação dele) — manda sempre, best-effort.
                await sendPushToVendedor(dest.email, {
                    title: '📅 Agendamento chegando',
                    body: dest.agendamentos.length > 1
                        ? `${dest.agendamentos.length} agendamentos em ${dataAlvoLabel}.`
                        : `${dest.agendamentos[0].cliente} — ${dataAlvoLabel}.`,
                    page: 'calendar', tag: 'lembrete-agendamento-' + dataAlvoLabel, tipo: 'aviso'
                });
            }
            resultado.seteDias = { vendedores: porVendedor.length, enviados };
        }

        // ── No dia: só notificação no celular, abrindo a central de
        // pendências na aba Hoje. Não grava na lista de Avisos (o retorno já
        // aparece em "Hoje" — seria o mesmo item duas vezes).
        if (!isConfigOn(config.lembrete_agendamento_dia_ativo)) {
            resultado.hoje = { enviados: 0, motivo: 'desligado_nas_configuracoes' };
        } else {
            const { dataAlvoLabel: hojeLabel, porVendedor: porVendedorHoje } = await computeLembretesAgendamento(null, 0);
            let enviadosHoje = 0;
            for (const dest of porVendedorHoje) {
                if (!dest.email) continue;
                const lista = dest.agendamentos;
                const nomes = lista.slice(0, 3).map((a) => a.cliente || 'Cliente').join(', ');
                // "Bom dia, Nome!" + a lista do dia (texto do aviso; o resto —
                // horário, quem recebe, liga/desliga no Admin — igual).
                const primeiro = String(dest.vendedor || '').trim().split(/\s+/)[0] || '';
                const nomeBonito = primeiro ? primeiro.charAt(0).toUpperCase() + primeiro.slice(1).toLowerCase() : '';
                const n = await sendPushOnly(dest.email, {
                    title: `☀️ Bom dia${nomeBonito ? ', ' + nomeBonito : ''}!`,
                    body: lista.length > 1
                        ? `Você tem ${lista.length} retornos hoje: ${nomes}${lista.length > 3 ? ` e mais ${lista.length - 3}` : ''}.`
                        : `Retorno hoje: ${lista[0].cliente || 'Cliente'}${lista[0].cidade ? ' — ' + lista[0].cidade : ''}${lista[0].observacao ? ': ' + lista[0].observacao : ''}`,
                    page: 'notificacoes', params: { tab: 'hoje' }, tag: 'retorno-hoje-' + hojeLabel
                });
                if (n) enviadosHoje++;
            }
            resultado.hoje = { vendedores: porVendedorHoje.length, enviados: enviadosHoje };
        }

        res.status(200).json(resultado);
    } catch (error) {
        console.error('cron-lembretes:', error);
        res.status(200).json({ status: 'error', message: error.message });
    }
}
