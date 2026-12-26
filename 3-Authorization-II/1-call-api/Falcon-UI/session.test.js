/**
 * @jest-environment node
 *
 * Session rules for a spoke, identical across every spoke: its tokens count
 * only while they match the shared session cookie. Runs the real page scripts.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM, CookieJar, VirtualConsole } = require('jsdom');

const MINUTE = 60 * 1000;
const STATE = 'a'.repeat(32);
const PORT = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8').match(/PORT \|\| (\d+)/)[1];
const ORIGIN = `http://localhost:${PORT}/`;
const read = (file) => fs.readFileSync(path.join(__dirname, 'public', file), 'utf8');

const windows = [];
afterEach(() => windows.splice(0).forEach((window) => window.close()));
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const entry = (name, minutes = 60) => ({ accessToken: `${name}-token`, idToken: null, username: name, expiresOn: Date.now() + minutes * MINUTE });

/** `cookie` is the shared session id, `stored` what this app has saved, `tab` this tab's sessionStorage. */
function openSpoke({ hash = '', cookie, idleMinutes = 0, stored, tab = {}, respond } = {}) {
    const cookieJar = new CookieJar();
    if (cookie) {
        cookieJar.setCookieSync(`bf_sid=${cookie}`, ORIGIN);
        cookieJar.setCookieSync(`bf_last_active=${Date.now() - idleMinutes * MINUTE}`, ORIGIN);
    }
    const dom = new JSDOM(read('index.html'), { url: ORIGIN + hash, runScripts: 'outside-only', cookieJar, virtualConsole: new VirtualConsole() });
    const { window } = dom;
    windows.push(window);
    window.fetch = respond || (() => new Promise(() => {}));
    window.Headers = Headers;
    if (stored) window.localStorage.setItem('blueflames.spoke.session', JSON.stringify(stored));
    Object.entries(tab).forEach(([key, value]) => window.sessionStorage.setItem(`blueflames.spoke.${key}`, value));

    const context = dom.getInternalVMContext();
    const run = (code) => vm.runInContext(code, context);
    [...window.document.querySelectorAll('script[src^="./"]')].forEach((s) => run(read(s.getAttribute('src'))));

    const text = (id) => window.document.getElementById(id).textContent;
    return {
        window,
        run,
        text,
        cookie: () => window.document.cookie,
        stored: () => JSON.parse(window.localStorage.getItem('blueflames.spoke.session')),
        tab: (key) => window.sessionStorage.getItem(`blueflames.spoke.${key}`),
        signedIn: () => text('welcome-div').startsWith('Welcome'),
        askedAuthWeb: () => window.sessionStorage.getItem('blueflames.spoke.pendingRequest') !== null,
        wake: () => window.dispatchEvent(new window.Event('focus')),
    };
}

const { THIS_APP } = (() => ({ THIS_APP: openSpoke().run('THIS_APP') }))();
const OWN = THIS_APP.resourceKey;
const session = (sid, name = 'sam') => ({ sid, tokens: { [OWN]: entry(name) } });
const reply = (params) => `#${new URLSearchParams({ authweb_token: 'T', username: 'sam', state: STATE, expiresOn: Date.now() + 60 * MINUTE, ...params })}`;
const pendingRequest = JSON.stringify({ state: STATE, resourceKey: OWN });

describe('opening a tab', () => {
    it('is signed in straight away when this app already has a token for the session', () => {
        const page = openSpoke({ cookie: 's1', stored: session('s1') });
        expect(page.signedIn()).toBe(true);
        expect(page.askedAuthWeb()).toBe(false);
    });

    it.each([
        ['the user signed out elsewhere, or closed the browser', {}],
        ['someone else has signed in since', { cookie: 's2' }],
        ['the session went idle', { cookie: 's1', idleMinutes: 16 }],
    ])('deletes stored tokens and asks AuthWeb when %s', (name, options) => {
        const page = openSpoke({ stored: session('s1'), ...options });
        expect(page.stored()).toBeNull();
        expect(page.signedIn()).toBe(false);
        expect(page.askedAuthWeb()).toBe(true);
    });
});

describe('replies from AuthWeb', () => {
    it('stores the token and the Graph token under the session', () => {
        const page = openSpoke({ cookie: 's1', hash: reply({ sid: 's1', graph_token: 'G', graph_expiresOn: Date.now() + 60 * MINUTE }), tab: { pendingRequest } });
        expect(page.stored()).toMatchObject({ sid: 's1', tokens: { [OWN]: { accessToken: 'T' }, graphMe: { accessToken: 'G' } } });
    });

    it.each([
        ['the user signed out mid-redirect', { reply: { sid: 's1' } }],
        ['the session changed mid-redirect', { cookie: 's2', reply: { sid: 's1' } }],
        ['the reply has no session', { cookie: 's1', reply: {} }],
        ['the token has already expired', { cookie: 's1', reply: { sid: 's1', expiresOn: Date.now() - MINUTE } }],
    ])('does not sign in when %s: asks again once, then stops with an error', (name, { cookie, reply: params }) => {
        const first = openSpoke({ cookie, hash: reply(params), tab: { pendingRequest } });
        expect(first.signedIn()).toBe(false);
        expect(first.askedAuthWeb()).toBe(true);
        expect(first.tab('failedReplies')).toBe('1');

        const second = openSpoke({ cookie, hash: reply(params), tab: { pendingRequest, failedReplies: '1' } });
        expect(second.signedIn()).toBe(false);
        expect(second.askedAuthWeb()).toBe(false);
        expect(second.text('own-response')).toContain('could not be completed');
    });
});

describe('while a tab is open', () => {
    it('drops everything and reloads to the signed-out screen when another app signs out', () => {
        const page = openSpoke({ cookie: 's1', stored: session('s1') });
        page.run('endSession()');
        page.wake();
        expect(page.stored()).toBeNull();
        expect(page.tab('signedOut')).toBe('1');

        const reloaded = openSpoke({ tab: { signedOut: '1' } });
        expect(reloaded.text('welcome-div')).toContain('signed out');
        expect(reloaded.askedAuthWeb()).toBe(false);
        expect(reloaded.tab('signedOut')).toBeNull(); // the next visit goes to AuthWeb as usual
    });

    it("drops the previous user's tokens when someone else signs in", () => {
        const page = openSpoke({ cookie: 's1', stored: session('s1') });
        page.run("startSession('s2')");
        page.wake();
        expect(page.stored()).toBeNull();
        expect(page.tab('signedOut')).toBeNull();
    });

    it('will not call the API with a token from an ended session', () => {
        const page = openSpoke({ cookie: 's1', stored: session('s1') });
        page.run('endSession()');
        expect(page.run(`getTokenForResource('${OWN}', 'own')`)).toBeNull();
    });

    it('signs out of every app when idle', () => {
        const page = openSpoke({ cookie: 's1', stored: session('s1') });
        page.window.document.cookie = `bf_last_active=${Date.now() - 16 * MINUTE}; Path=/`;
        page.wake();
        expect(page.cookie()).toBe('');
        expect(page.stored()).toBeNull();
    });

    it('warns in the last minute, using activity from any app', () => {
        const page = openSpoke({ cookie: 's1', stored: session('s1'), idleMinutes: 14.5 });
        const hidden = () => page.window.document.getElementById('idle-warning-banner').classList.contains('d-none');
        page.run('updateIdleWarning()');
        expect(hidden()).toBe(false);
        expect(Number(page.text('idle-countdown'))).toBeLessThanOrEqual(30);
        page.window.document.cookie = `bf_last_active=${Date.now()}; Path=/`; // the user is busy in another app
        page.run('updateIdleWarning()');
        expect(hidden()).toBe(true);
    });
});

it('signing out removes the cookie, the tokens and the network log', () => {
    const page = openSpoke({ cookie: 's1', stored: session('s1') });
    page.run("logNetworkEntry({ type: 'fetch', method: 'GET', url: 'https://x.example/', status: 200, responseBody: 'SECRET' })");
    page.run('signOutOfSpoke()');
    expect(page.cookie()).toBe('');
    expect(page.stored()).toBeNull();
    expect(page.window.sessionStorage.getItem('blueflames.networkLog')).not.toContain('SECRET');
});

describe('roles', () => {
    const openWithRoles = async (roles) => {
        const page = openSpoke({ cookie: 's1', stored: session('s1') });
        page.window.fetch = async () => new Response(JSON.stringify({ id: 'u', roles }), { headers: { 'content-type': 'application/json' } });
        page.run("THIS_APP.meEndpoint = 'http://gateway.example/me'");
        await page.run('showRoles()');
        return !page.window.document.getElementById('admin-panel').classList.contains('d-none');
    };

    it('shows the admin panel only to admins of this app', async () => {
        expect(await openWithRoles([`${THIS_APP.name}.Admin`])).toBe(true);
        expect(await openWithRoles([`${THIS_APP.name}.Viewer`])).toBe(false);
        expect(await openWithRoles(['Other.Admin'])).toBe(false);
    });
});

describe('API errors', () => {
    const respondWith = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

    it.each([
        [401, { error: 'Unauthorized' }, 'not accepted (401: Unauthorized)'],
        [403, { error: { message: 'No role' } }, "don't have permission (403: No role)"],
        [500, {}, 'request failed (500)'],
    ])('shows a %i as an error, not as data', async (status, body, message) => {
        const page = openSpoke({ cookie: 's1', stored: session('s1'), respond: respondWith(status, body) });
        await settle();
        expect(page.text('own-response')).toContain(message);
        expect(page.window.document.getElementById('own-response').classList.contains('is-error')).toBe(true);
    });

    it('shows a successful response as data', async () => {
        const page = openSpoke({ cookie: 's1', stored: session('s1'), respond: respondWith(200, { message: 'Hello' }) });
        await settle();
        expect(page.text('own-response')).toContain('Hello');
    });
});
