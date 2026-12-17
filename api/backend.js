import { checkRateLimit } from '../lib/common.js';
import { readSession } from '../lib/security.js';
import { handleLogin, handleForgotPassword, handleLoginWithPin, handleSetupPin, handleRemovePin, handleAdminSetPin } from '../lib/handlers/auth.js';
import { handleGetVisits, handleGetVisitById, handleCreateVisit, handleUpdateVisit, handleDeleteVisit, handleLinkVisitaFunil, handleLinkVisitaProposta, handleToggleSinalizarVisita, handleGetVisitasSinalizadas, handleFecharVisitaOpen } from '../lib/handlers/visits.js';
import { handleGetProposals, handleGetProposalById, handleCreateProposal, handleUpdateProposal, handleDeleteProposal, handleDeleteProposalBatch, handleMarkPropostaNaoDuplicado } from '../lib/handlers/proposals.js';
import {
    handleGetFunil, handleGetFunilById, handleCreateFunil, handleUpdateFunil, handleDeleteFunil, handleDeleteFunilBatch, handleDebugFunilHeaders, handleMarkFunilNaoDuplicado
} from '../lib/handlers/funil.js';
import {
    handleCriarCampanha, handleGetCampanha, handleResponderCampanhaItem, handleGetCampanhas, handleDeleteCampanha, handleDeleteCampanhaBatch,
    handleBackfillAgendamentosCampanha, handleCloseAgendamentosCampanhasConcluidas, handleEncerrarCampanha, handleUpdateCampanhaItemRespondidoEm, handleUpdateCampanhaPrazo, handleTocarItensCampanhaBatch
} from '../lib/handlers/campanhas.js';
import {
    handleGetContratos, handleGetContratoById, handleCreateContrato, handleUpdateContrato, handleDeleteContrato,
    handleUploadContratoPdf, handleGetContratoAnexoArquivo, handleGetContratosLegacyData
} from '../lib/handlers/contratos.js';
import {
    handleGetAgendamentos, handleCreateAgendamento, handleUpdateAgendamento, handleDeleteAgendamento
} from '../lib/handlers/agendamentos.js';
import {
    handleGetManutencoes, handleGetManutencaoById, handleCreateManutencao, handleUpdateManutencao,
    handleDeleteManutencao, handleApproveManutencao, handleGetManutencaoModelos, handleSaveManutencaoModelo,
    handleDeleteManutencaoModelo, handleGetClientesPrincipais, handleAddClientePrincipal, handleRemoveClientePrincipal,
    handleUploadManutencaoFoto, handleDeleteManutencaoFoto
} from '../lib/handlers/manutencao.js';
import {
    handleGetRadarCidadesDisponiveis, handleGetRadarClientes, handleUpdateRadarClienteStatus,
    handleImportRadarClientesCsv, handleCruzarClientesComRadar,
    handleRenovarReservaRadarCliente,
    handleRegistrarAcessoRadar, handleGetRadarAcessos, handleGetRadarPanorama,
    handleReservarRadarCliente, handleSetRadarClienteIndicacao,
    handleGetRadarCidadesAdmin, handleSetCidadeRestricao
} from '../lib/handlers/radar.js';
import {
    handleImportVisitasLegacy, handleImportPropostasLegacy, handleImportFunilLegacy, handleImportClientesLegacy,
    handleHideClientesCnpj
} from '../lib/handlers/importacao.js';
import {
    handleGetRelatoriosTecnicos, handleGetRelatorioTecnicoById, handleCreateRelatorioTecnico,
    handleUpdateRelatorioTecnico, handleDeleteRelatorioTecnico,
    handleGetRelatorioTecnicoModelos, handleSaveRelatorioTecnicoModelo, handleDeleteRelatorioTecnicoModelo
} from '../lib/handlers/relatorioTecnico.js';
import { handleGetDashboardData, handleGetPendenciasPorVendedor } from '../lib/handlers/dashboard.js';
import { handleGetAdminData, handleSaveUser, handleSetUserAtivo, handleDeleteUser, handleSaveNotificationConfig, handleSaveLookupList, handleGetHealthPanel, handleForceRefreshData } from '../lib/handlers/admin.js';
import { handleGetFormData } from '../lib/handlers/formdata.js';
import { handleGetEmailConfig, handleGetConfigVersion, handleSaveEmailConfig, handleGetManutencao, handleSolicitarTesteWhatsapp } from '../lib/handlers/config.js';
import {
    handleSubscribePush, handleUnsubscribePush, handleSendPushNotification,
    handleGetNotificacoes, handleMarcarNotificacaoLida, handleNotifyRegistroCriado
} from '../lib/handlers/push.js';
import { handleGetResumoDiario, handleTestResumoDiario } from '../lib/handlers/resumo.js';
import { handleTestLembreteAgendamento } from '../lib/handlers/lembretesAgendamento.js';
import { handleTestLembreteClientes } from '../lib/handlers/lembreteClientes.js';
import {
    handleGetLembretesAdmin, handleCreateLembreteAdmin, handleUpdateLembreteAdmin, handleDeleteLembreteAdmin,
    handleCriarLembreteSistemaComodato
} from '../lib/handlers/lembretesAdmin.js';
import {
    handleGetComodatos, handleCreateComodatoLote, handleMarcarComodatoRetirado,
    handleRegistrarConferenciaComodato, handleGerarContratoComodato,
    handleLerDocumentoComodato, handleVerificarAnexoComodato, handleAnexarArquivoComodato, handleResolverComodatoPendente,
    handleEditarComodato, handleExcluirComodato
} from '../lib/handlers/comodatos.js';
import {
    handleGetComodatoCatalogo, handleSaveComodatoCatalogoItem,
    handleUploadComodatoCatalogoFoto, handleDeleteComodatoCatalogoItem
} from '../lib/handlers/comodatoCatalogo.js';

function parseBody(req) {
    if (!req.body) return {};
    if (typeof req.body === 'string') {
        try { return JSON.parse(req.body); } catch (e) { return {}; }
    }
    return req.body;
}

function getBearerToken(req) {
    const value = String(req.headers.authorization || '');
    return value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

const HANDLERS = {
    login: handleLogin,
    loginWithPin: handleLoginWithPin,
    setupPin: handleSetupPin,
    adminSetPin: handleAdminSetPin,
    removePin: handleRemovePin,
    forgotPassword: handleForgotPassword,
    getVisits: handleGetVisits,
    getVisitById: handleGetVisitById,
    createVisit: handleCreateVisit,
    updateVisit: handleUpdateVisit,
    deleteVisit: handleDeleteVisit,
    linkVisitaFunil: handleLinkVisitaFunil,
    linkVisitaProposta: handleLinkVisitaProposta,
    toggleSinalizarVisita: handleToggleSinalizarVisita,
    fecharVisitaOpen: handleFecharVisitaOpen,
    getVisitasSinalizadas: handleGetVisitasSinalizadas,
    getProposals: handleGetProposals,
    getProposalById: handleGetProposalById,
    createProposal: handleCreateProposal,
    updateProposal: handleUpdateProposal,
    deleteProposal: handleDeleteProposal,
    deleteProposalBatch: handleDeleteProposalBatch,
    markPropostaNaoDuplicado: handleMarkPropostaNaoDuplicado,
    getFunil: handleGetFunil,
    getFunilById: handleGetFunilById,
    createFunil: handleCreateFunil,
    updateFunil: handleUpdateFunil,
    deleteFunil: handleDeleteFunil,
    deleteFunilBatch: handleDeleteFunilBatch,
    markFunilNaoDuplicado: handleMarkFunilNaoDuplicado,
    criarCampanha: handleCriarCampanha,
    getCampanha: handleGetCampanha,
    responderCampanhaItem: handleResponderCampanhaItem,
    updateCampanhaItemRespondidoEm: handleUpdateCampanhaItemRespondidoEm,
    updateCampanhaPrazo: handleUpdateCampanhaPrazo,
    getCampanhas: handleGetCampanhas,
    encerrarCampanha: handleEncerrarCampanha,
    deleteCampanha: handleDeleteCampanha,
    deleteCampanhaBatch: handleDeleteCampanhaBatch,
    tocarItensCampanhaBatch: handleTocarItensCampanhaBatch,
    backfillAgendamentosCampanha: handleBackfillAgendamentosCampanha,
    closeAgendamentosCampanhasConcluidas: handleCloseAgendamentosCampanhasConcluidas,
    debugFunilHeaders: handleDebugFunilHeaders,
    getContratos: handleGetContratos,
    getContratoById: handleGetContratoById,
    createContrato: handleCreateContrato,
    uploadContratoPdf: handleUploadContratoPdf,
    getContratoAnexoArquivo: handleGetContratoAnexoArquivo,
    updateContrato: handleUpdateContrato,
    deleteContrato: handleDeleteContrato,
    getContratosLegacyData: handleGetContratosLegacyData,
    getAgendamentos: handleGetAgendamentos,
    createAgendamento: handleCreateAgendamento,
    notifyRegistroCriado: handleNotifyRegistroCriado,
    updateAgendamento: handleUpdateAgendamento,
    deleteAgendamento: handleDeleteAgendamento,
    getManutencoes: handleGetManutencoes,
    getManutencaoById: handleGetManutencaoById,
    createManutencao: handleCreateManutencao,
    updateManutencao: handleUpdateManutencao,
    uploadManutencaoFoto: handleUploadManutencaoFoto,
    deleteManutencaoFoto: handleDeleteManutencaoFoto,
    deleteManutencao: handleDeleteManutencao,
    approveManutencao: handleApproveManutencao,
    getManutencaoModelos: handleGetManutencaoModelos,
    saveManutencaoModelo: handleSaveManutencaoModelo,
    deleteManutencaoModelo: handleDeleteManutencaoModelo,
    getClientesPrincipais: handleGetClientesPrincipais,
    addClientePrincipal: handleAddClientePrincipal,
    removeClientePrincipal: handleRemoveClientePrincipal,
    getRadarCidadesDisponiveis: handleGetRadarCidadesDisponiveis,
    getRadarClientes: handleGetRadarClientes,
    updateRadarClienteStatus: handleUpdateRadarClienteStatus,
    importRadarClientesCsv: handleImportRadarClientesCsv,
    cruzarClientesComRadar: handleCruzarClientesComRadar,
    renovarReservaRadarCliente: handleRenovarReservaRadarCliente,
    registrarAcessoRadar: handleRegistrarAcessoRadar,
    getRadarAcessos: handleGetRadarAcessos,
    getRadarPanorama: handleGetRadarPanorama,
    reservarRadarCliente: handleReservarRadarCliente,
    setRadarClienteIndicacao: handleSetRadarClienteIndicacao,
    getRadarCidadesAdmin: handleGetRadarCidadesAdmin,
    setCidadeRestricao: handleSetCidadeRestricao,
    importVisitasLegacy: handleImportVisitasLegacy,
    importPropostasLegacy: handleImportPropostasLegacy,
    importFunilLegacy: handleImportFunilLegacy,
    importClientesLegacy: handleImportClientesLegacy,
    hideClientesCnpj: handleHideClientesCnpj,
    getDashboardData: handleGetDashboardData,
    getPendenciasPorVendedor: handleGetPendenciasPorVendedor,
    getAdminData: handleGetAdminData,
    saveUser: handleSaveUser,
    setUserAtivo: handleSetUserAtivo,
    deleteUser: handleDeleteUser,
    saveNotificationConfig: handleSaveNotificationConfig,
    saveLookupList: handleSaveLookupList,
    getFormData: handleGetFormData,
    getEmailConfig: handleGetEmailConfig,
    getConfigVersion: handleGetConfigVersion,
    saveEmailConfig: handleSaveEmailConfig,
    solicitarTesteWhatsapp: handleSolicitarTesteWhatsapp,
    getManutencao: handleGetManutencao,
    getHealthPanel: handleGetHealthPanel,
    forceRefreshData: handleForceRefreshData,
    getRelatoriosTecnicos: handleGetRelatoriosTecnicos,
    getRelatorioTecnicoById: handleGetRelatorioTecnicoById,
    createRelatorioTecnico: handleCreateRelatorioTecnico,
    updateRelatorioTecnico: handleUpdateRelatorioTecnico,
    deleteRelatorioTecnico: handleDeleteRelatorioTecnico,
    getRelatorioTecnicoModelos: handleGetRelatorioTecnicoModelos,
    saveRelatorioTecnicoModelo: handleSaveRelatorioTecnicoModelo,
    deleteRelatorioTecnicoModelo: handleDeleteRelatorioTecnicoModelo,
    subscribePush: handleSubscribePush,
    unsubscribePush: handleUnsubscribePush,
    sendPushNotification: handleSendPushNotification,
    getNotificacoes: handleGetNotificacoes,
    marcarNotificacaoLida: handleMarcarNotificacaoLida,
    getResumoDiario: handleGetResumoDiario,
    testResumoDiario: handleTestResumoDiario,
    testLembreteAgendamento: handleTestLembreteAgendamento,
    testLembreteClientes: handleTestLembreteClientes,
    getLembretesAdmin: handleGetLembretesAdmin,
    createLembreteAdmin: handleCreateLembreteAdmin,
    updateLembreteAdmin: handleUpdateLembreteAdmin,
    deleteLembreteAdmin: handleDeleteLembreteAdmin,
    criarLembreteSistemaComodato: handleCriarLembreteSistemaComodato,
    getComodatos: handleGetComodatos,
    lerDocumentoComodato: handleLerDocumentoComodato,
    verificarAnexoComodato: handleVerificarAnexoComodato,
    anexarArquivoComodato: handleAnexarArquivoComodato,
    resolverComodatoPendente: handleResolverComodatoPendente,
    editarComodato: handleEditarComodato,
    excluirComodato: handleExcluirComodato,
    createComodatoLote: handleCreateComodatoLote,
    marcarComodatoRetirado: handleMarcarComodatoRetirado,
    registrarConferenciaComodato: handleRegistrarConferenciaComodato,
    gerarContratoComodato: handleGerarContratoComodato,
    getComodatoCatalogo: handleGetComodatoCatalogo,
    saveComodatoCatalogoItem: handleSaveComodatoCatalogoItem,
    uploadComodatoCatalogoFoto: handleUploadComodatoCatalogoFoto,
    deleteComodatoCatalogoItem: handleDeleteComodatoCatalogoItem,
    ping: async () => ({ status: 'ok' })
};

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        res.status(405).json({ status: 'error', message: 'Method not allowed.' });
        return;
    }

    try {
        const body = parseBody(req);
        const action = body.action;
        const payload = body.payload || {};

        if (action !== 'ping' && action !== 'login' && action !== 'loginWithPin' && action !== 'forgotPassword') {
            const session = readSession(getBearerToken(req));
            payload.user = session;
            const rlEmail = session.email;
            // Ações sem usuário autenticado (ex.: getManutencao, chamada antes do
            // login) caem pro IP do cliente, senão o rate limit é ignorado de fato
            // (checkRateLimit não faz nada com chave vazia).
            checkRateLimit(rlEmail);
        }

        const fn = HANDLERS[action];
        const response = fn ? await fn(payload) : { status: 'error', message: 'Acao desconhecida.' };

        res.status(200).json(response);
    } catch (error) {
        // "transient" (ver lib/sheets.js) diz pro front que é falha passageira
        // da infra, não erro de validação — deixa o attemptOrQueue enfileirar
        // e reenviar sozinho depois em vez de só mostrar o erro.
        res.status(200).json({ status: 'error', message: error.message, ...(error.transient ? { transient: true } : {}) });
    }
}
