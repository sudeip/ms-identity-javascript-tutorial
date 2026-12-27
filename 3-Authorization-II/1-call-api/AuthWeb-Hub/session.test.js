/**
 * @jest-environment node
 *
 * Session rules: MSAL's cache outlives the browser, so it must count only while
 * the shared session cookie says someone is signed in. Runs the real page
 * scripts against a stand-in for MSAL.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM, CookieJar, VirtualConsole } = require('jsdom');

const { loadConfig, browserScript } = require('../config');

const config = loadConfig();
const MINUTE = 60 * 1000;
const read = (file) => (path.basename(file) === 'config.js' ? browserScript(config, null) : fs.readFileSync(path.join(__dirname, 'public', file), 'utf8'));
const SCRIPTS = ['config.js', 'apps.js', 'authConfig.js', 'networkLog.js', 'claimUtils.js', 'session.js', 'broker.js', 'authRedirect.js'];

const SAM = { homeAccountId: 'sam-id', username: 'sam@example.com', idTokenClaims: {} };
const KIM = { homeAccountId: 'kim-id', username: 'kim@example.com', idTokenClaims: {} };
const TITAN_QUERY = `?app=1&return=${encodeURIComponent('http://localhost:3000/')}&state=${'a'.repeat(32)}`;

const windows = [];
afterEach(() => windows.splice(0).forEach((window) => window.close()));

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Opens a hub tab. `accounts` is what MSAL has cached; `redirectAccount` is a sign-in that just completed. */
async function openHub({ query = '', accounts = [], redirectAccount, sid, owner = SAM, idleMinutes = 0, cookies = true } = {}) {
    const cookieJar = new CookieJar();
    if (sid) {
        cookieJar.setCookieSync(`bf_sid_test=${sid}`, 'http://localhost:3900/');
        cookieJar.setCookieSync(`bf_last_active=${Date.now() - idleMinutes * MINUTE}`, 'http://localhost:3900/');
    }
    const dom = new JSDOM(read('index.html'), {
        url: `http://localhost:3900/${query}`,
        runScripts: 'outside-only',
        cookieJar,
        virtualConsole: new VirtualConsole(),
    });
    const { window } = dom;
    windows.push(window);
    window.fetch = () => new Promise(() => {});
    if (!window.crypto.randomUUID) window.crypto.randomUUID = require('crypto').randomUUID;
    if (!cookies) Object.defineProperty(window.document, 'cookie', { get: () => '', set: () => {} });
    if (sid) window.localStorage.setItem('authweb.session', JSON.stringify({ sid, homeAccountId: owner.homeAccountId, username: owner.username }));

    const state = { accounts: [...accounts], entraLogouts: [], logins: 0 };
    if (redirectAccount) state.accounts.push(redirectAccount);
    window.msal = {
        LogLevel: {},
        InteractionRequiredAuthError: class extends Error {},
        PublicClientApplication: class {
            setNavigationClient() {}
            getAllAccounts() { return [...state.accounts]; }
            async handleRedirectPromise() { return redirectAccount ? { account: redirectAccount } : null; }
            async acquireTokenSilent({ scopes, account }) {
                if (state.duringAcquire) state.duringAcquire();
                return { accessToken: `token:${scopes[0]}`, idToken: '', account, expiresOn: new Date(Date.now() + 60 * MINUTE) };
            }
            async loginRedirect() { state.logins += 1; }
            async logoutRedirect({ account, onRedirectNavigate, logoutHint }) {
                state.accounts = account ? state.accounts.filter((a) => a.homeAccountId !== account.homeAccountId) : [];
                if (!onRedirectNavigate) state.entraLogouts.push({ logoutHint, cookieAtLogout: window.document.cookie });
            }
        },
    };

    const context = dom.getInternalVMContext();
    const run = (code) => vm.runInContext(code, context);
    SCRIPTS.slice(0, -1).forEach((file) => run(read(file)));
    // Record the reply instead of navigating, which jsdom cannot do.
    window.replies = [];
    run('sendTokenBack = (request, result, graph) => replies.push({ request, result, graph, sid: getActiveSessionId() })');
    run('sendErrorBack = (request, message) => replies.push({ request, message })');
    run(read('authRedirect.js'));
    await settle();

    return {
        window,
        state,
        run,
        replies: window.replies,
        cookie: () => window.document.cookie,
        signedInAs: () => run('currentAccount()')?.username ?? null,
        shows: (id) => !window.document.getElementById(id).classList.contains('d-none'),
    };
}

it('shows the names from the settings, and no others', async () => {
    const hub = await openHub({ query: TITAN_QUERY });
    hub.run(read('landing.js'));
    const shown = hub.window.document.title + hub.window.document.body.textContent;
    [config.brand, config.hub.name, ...Object.values(config.apps).map((app) => app.name)].forEach((name) => expect(shown).toContain(name));
    expect(shown).not.toMatch(/titan|phoenix|falcon|blueflames|undefined/i);
});

describe('starting a session', () => {
    it('creates the session cookie when sign-in completes, and answers the waiting app', async () => {
        const hub = await openHub({ query: TITAN_QUERY, redirectAccount: SAM });
        expect(hub.cookie()).toMatch(/bf_sid_test=[0-9a-f-]{36}/);
        expect(hub.replies).toHaveLength(1);
        expect(hub.cookie()).toContain(hub.replies[0].sid);
        expect(hub.replies[0].graph.accessToken).toBe('token:User.Read');
    });

    it('keeps the session when the same user completes a step-up', async () => {
        const hub = await openHub({ sid: 'sid-1', accounts: [], redirectAccount: SAM });
        expect(hub.cookie()).toContain('bf_sid_test=sid-1');
    });

    it('replaces the session and drops the old account when a different user signs in', async () => {
        const hub = await openHub({ sid: 'sid-1', accounts: [SAM], redirectAccount: KIM });
        expect(hub.cookie()).not.toContain('sid-1');
        expect(hub.signedInAs()).toBe(KIM.username);
        expect(hub.state.accounts).toEqual([KIM]);
    });

    it('reports blocked cookies instead of looping', async () => {
        const hub = await openHub({ query: TITAN_QUERY, redirectAccount: SAM, cookies: false });
        expect(hub.replies).toEqual([expect.objectContaining({ message: expect.stringContaining('cookie') })]);
        expect(hub.state.accounts).toEqual([]);
    });
});

describe('opening another tab', () => {
    it('is already signed in and answers silently', async () => {
        const hub = await openHub({ query: TITAN_QUERY, sid: 'sid-1', accounts: [SAM] });
        expect(hub.replies[0]).toMatchObject({ sid: 'sid-1' });
        expect(hub.state.logins).toBe(0);
    });

    it.each([
        ['the browser was closed (cookie gone)', {}],
        ['the session went idle', { sid: 'sid-1', idleMinutes: 16 }],
        ['the clock moved back', { sid: 'sid-1', idleMinutes: -10 }],
    ])('never reuses cached tokens when %s', async (name, options) => {
        const hub = await openHub({ query: TITAN_QUERY, accounts: [SAM], ...options });
        expect(hub.replies).toEqual([]);
        expect(hub.state.accounts).toEqual([]);
        expect(hub.state.entraLogouts).toHaveLength(1);
        expect(hub.cookie()).toBe('');
        expect(hub.window.sessionStorage.getItem('authweb.broker.pending')).toContain('titanApp'); // resumes after sign-in
    });

    it('does not trust a cookie that belongs to another session', async () => {
        const hub = await openHub({ sid: 'sid-1', accounts: [SAM] });
        hub.window.document.cookie = 'bf_sid_test=sid-2; Path=/';
        expect(hub.signedInAs()).toBeNull();
    });
});

describe('ending a session', () => {
    it('removes the cookie before going to Entra ID', async () => {
        const hub = await openHub({ query: '?signout=1', sid: 'sid-1', accounts: [SAM] });
        expect(hub.state.entraLogouts).toEqual([{ logoutHint: SAM.username, cookieAtLogout: '' }]);
        expect(hub.state.accounts).toEqual([]);
    });

    it('clears the network log, which records tokens', async () => {
        const hub = await openHub({ sid: 'sid-1', accounts: [SAM] });
        hub.run("logNetworkEntry({ type: 'fetch', method: 'POST', url: 'https://x.example/', status: 200, responseBody: 'SECRET' })");
        await hub.run('signOut()');
        expect(hub.window.sessionStorage.getItem('blueflames.networkLog')).not.toContain('SECRET');
    });

    it('signs this tab out when the cookie is removed by another app', async () => {
        const hub = await openHub({ sid: 'sid-1', accounts: [SAM] });
        expect(hub.shows('signOut')).toBe(true);
        hub.run('endSession()');
        hub.window.dispatchEvent(new hub.window.Event('focus'));
        await settle();
        expect(hub.shows('signIn')).toBe(true);
        expect(hub.state.accounts).toEqual([]);
    });

    it('does not hand over a token if the user signs out while it is being fetched', async () => {
        const hub = await openHub({ sid: 'sid-1', accounts: [SAM] });
        hub.state.duringAcquire = () => hub.run('endSession()');
        hub.window.request = { appKey: 'titanApp', resourceKey: 'titanApp', returnUrl: 'http://localhost:3000/', state: 'a'.repeat(32) };
        await hub.run('resolveBrokerRequest(request)');
        expect(hub.replies).toEqual([]);
        expect(hub.shows('signIn')).toBe(true);
    });
});

describe('activity', () => {
    const age = (hub) => Date.now() - Number(hub.cookie().match(/bf_last_active=(\d+)/)[1]);
    const press = (hub) => hub.window.document.dispatchEvent(new hub.window.Event('keydown'));

    it('extends an active session', async () => {
        const hub = await openHub({ sid: 'sid-1', accounts: [SAM], idleMinutes: 10 });
        press(hub);
        expect(age(hub)).toBeLessThan(MINUTE);
    });

    it('ends an idle session instead of reviving it', async () => {
        const hub = await openHub({ sid: 'sid-1', accounts: [SAM] });
        hub.window.document.cookie = `bf_last_active=${Date.now() - 16 * MINUTE}; Path=/`;
        press(hub);
        await settle();
        expect(hub.state.entraLogouts).toHaveLength(1);
        expect(hub.cookie()).toBe('');
    });
});
