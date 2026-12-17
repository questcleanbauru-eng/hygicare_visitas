// Intercepts every call to the Google Apps Script endpoint with canned
// responses, so smoke tests don't depend on the real (slow) backend.
export const MOCK_USER = { email: 'test@example.com', name: 'Teste Usuario', profile: 'Admin', gerencia: 'Bauru' };

const DEFAULT_RESPONSES = {
    ping: () => ({ status: 'ok' }),
    login: () => ({ status: 'success', userData: MOCK_USER, accessToken: 'test-session-token' }),
    getDashboardData: () => ({
        status: 'success',
        data: {
            weeklyVisits: 3, openProposals: 5, overdueProposals: 2, funilAtivo: 4, overdueFunil: 1,
            visitsByDay: [], recentVisits: [], recentProposals: [], recentFunil: []
        }
    }),
    getVisits: () => ({ status: 'success', visits: [], scope: '10d' }),
    getProposals: () => ({ status: 'success', proposals: [], scope: '10d' }),
    getFunil: () => ({ status: 'success', funil: [], scope: '10d' }),
    getFormData: () => ({
        status: 'success',
        data: { cidades: [], areasAtuacao: [], potenciaisCliente: [], aplicacoes: [], equipamentos: [], tiposVisita: [], clientes: [], vendedores: [], tecnicos: [], veiculos: [] }
    }),
    getConfigVersion: () => ({ status: 'success', version: '1' }),
    getAdminData: () => ({
        status: 'success',
        data: {
            users: [{ nomeVendedor: 'Teste Usuario', emailLogin: 'test@example.com', perfil: 'Admin', gerencia: 'Bauru', ultimoLogin: '' }],
            notifications: [],
            lookups: { cidades: [], areasAtuacao: [], potenciaisCliente: [], aplicacoes: [], equipamentos: [], tecnicos: [] }
        }
    }),
    getEmailConfig: () => ({ status: 'success', data: {} })
};

export async function mockBackend(page, overrides = {}) {
    const responses = { ...DEFAULT_RESPONSES, ...overrides };
    await page.route('**/api/backend', async (route) => {
        const body = JSON.parse(route.request().postData() || '{}');
        const handler = responses[body.action];
        const resp = handler ? await handler(body.payload || {}) : { status: 'error', message: 'unmocked action: ' + body.action };
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(resp) });
    });
}

export async function login(page, path = '/') {
    await page.goto(path);
    // Tela de login abre no modo PIN por padrão (ver src/js/pages/auth.js) —
    // precisa alternar pra e-mail+senha antes de preencher os campos.
    await page.click('#login-use-password');
    await page.fill('#login-email', MOCK_USER.email);
    await page.fill('#login-password', 'x');
    await page.click('#login-button');
    // Login por senha sem PIN cadastrado ainda oferece criar um — dispensa
    // pra não bloquear o resto do teste atrás desse overlay.
    await page.locator('#pin-setup-skip').click({ timeout: 5000 }).catch(() => {});
    await page.waitForSelector('#bottom-nav .nav-btn', { timeout: 5000 });
}
