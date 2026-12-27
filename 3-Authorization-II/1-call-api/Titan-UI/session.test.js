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
const { loadConfig, browserScript } = require('../config');

const config = loadConfig();
const APP_KEY = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8').match(/APP_KEY = '(\w+)'/)[1];
const PORT = config.apps[APP_KEY].port;
const ORIGIN = `http://localhost:${PORT}/`;
const read = (file) => (path.basename(file) === 'config.js' ? browserScript(config, APP_KEY) : fs.readFileSync(path.join(__dirname, 'public', file), 'utf8'));

const windows = [];
afterEach(() => windows.splice(0).forEach((window) => window.close()));
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const entry = (name, minutes = 60) => ({ accessToken: `${name}-token`, idToken: null, username: name, expiresOn: Date.now() + minutes * MINUTE });

/** `cookie` is the shared session id, `stored` what this app has saved, `tab` this tab's sessionStorage. */
function openSpoke({ hash = '', cookie, idleMinutes = 0, stored, tab = {}, respond } = {}) {
    const cookieJar = new CookieJar();
    if (cookie) {
        cookieJar.setCookieSync(`bf_sid_test=${cookie}`, ORIGIN);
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

it('shows the names from the settings, and no others', () => {
    const page = openSpoke({ cookie: 's1', stored: session('s1') });
    const shown = page.window.document.title + page.window.document.body.textContent;
    [config.brand, config.hub.name, ...Object.values(config.apps).map((app) => app.name)].forEach((name) => expect(shown).toContain(name));
    expect(shown).not.toMatch(/titan|phoenix|falcon|blueflames|undefined/i);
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
        expect(await openWithRoles([`${THIS_APP.rolePrefix}.Admin`])).toBe(true);
        expect(await openWithRoles([`${THIS_APP.rolePrefix}.Viewer`])).toBe(false);
        expect(await openWithRoles(['Other.Admin'])).toBe(false);
    });
});

describe('profile in the header', () => {
    const PHOTO = [255, 216, 255, 0];
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const jpeg = () => new Response(Uint8Array.from(PHOTO), { headers: { 'content-type': 'image/jpeg' } });
    const idToken = ['{}', JSON.stringify({ name: 'José Lee' }), ''].map((part) => Buffer.from(part).toString('base64url')).join('.');

    /** `details` and `photo` make Graph's two replies; every other call hangs. */
    async function openWithGraph({ details = () => json({ displayName: 'Sam Lee', jobTitle: 'Barista' }), photo = jpeg, stored, duringCall } = {}) {
        const calls = [];
        const respond = async (url, { headers }) => {
            if (!url.startsWith('https://graph.microsoft.com/')) return new Promise(() => {});
            calls.push({ url, token: headers.get('Authorization') });
            await settle();
            if (duringCall) duringCall(page);
            return url.includes('/photos/') ? photo() : details();
        };
        const tokens = { [OWN]: { ...entry('sam'), idToken }, graphMe: entry('graph') };
        const page = openSpoke({ cookie: 's1', stored: stored || { sid: 's1', tokens }, respond });
        const atOnce = page.text('profile-name');
        await settle();
        await settle();
        await settle();
        const shown = (id) => !page.window.document.getElementById(id).classList.contains('d-none');
        return { page, calls, atOnce, shown, name: page.text('profile-name'), title: page.text('profile-title') };
    }

    it('shows the name at once, then the title and photo, and saves them with the session', async () => {
        const { page, calls, atOnce, shown, name, title } = await openWithGraph();
        expect(atOnce).toBe('José Lee');
        expect([name, title]).toEqual(['Sam Lee', 'Barista']);
        expect(shown('profile-photo')).toBe(true);
        expect(shown('profile-initials')).toBe(false);
        expect(page.window.document.getElementById('profile-photo').src).toBe(`data:image/jpeg;base64,${Buffer.from(PHOTO).toString('base64')}`);
        expect(calls.map((call) => call.token)).toEqual(['Bearer graph-token', 'Bearer graph-token']);
        expect(page.stored()).toMatchObject({ profile: { name: 'Sam Lee', title: 'Barista' }, tokens: { [OWN]: { username: 'sam' } } });

        const second = await openWithGraph({ stored: page.stored() });
        expect(second.calls).toEqual([]);
        expect([second.name, second.shown('profile-photo')]).toEqual(['Sam Lee', true]);

        second.page.run(`cacheToken('graphMe', { accessToken: 'new' })`); // a token refresh keeps the profile
        expect(second.page.stored().profile.name).toBe('Sam Lee');
        second.page.run('signOutOfSpoke()');
        expect(second.page.stored()).toBeNull();
    });

    it('shows initials when there is no photo, and no title when it is empty', async () => {
        const { page, shown } = await openWithGraph({ details: () => json({ displayName: 'Sam Lee', jobTitle: null }), photo: () => json({}, 404) });
        expect(shown('profile-photo')).toBe(false);
        expect(page.text('profile-initials')).toBe('SL');
        expect(shown('profile-title')).toBe(false);
        expect(page.stored().profile.photo).toBeNull(); // known to have none, so not asked again
    });

    it.each([
        ['the photo', { photo: () => json({}, 503) }, ['Sam Lee', 'Barista']],
        ['the details', { details: () => json({}, 503) }, ['José Lee', '']],
    ])('keeps the rest, and tries again next time, when %s cannot be loaded', async (what, options, expected) => {
        const { page, name, title } = await openWithGraph(options);
        expect([name, title]).toEqual(expected);
        expect(page.stored().profile).toBeUndefined();
    });

    it("does not show or save the previous user's profile when someone else signs in meanwhile", async () => {
        const { page, name } = await openWithGraph({ duringCall: (current) => current.run("startSession('s2')") });
        expect(name).toBe('José Lee');
        expect(page.stored().profile).toBeUndefined();
    });

    it('still shows the name without a Graph token, and does not redirect for one', () => {
        const page = openSpoke({ cookie: 's1', stored: session('s1') });
        expect(page.text('profile-name')).toBe('sam');
        expect(page.askedAuthWeb()).toBe(false);
    });

    it.each([['Sam Lee', 'SL'], ['Ana Maria de Souza', 'AS'], ['Sam Lee (Contractor)', 'SL'], ['élodie', 'É'], ['sam@x.example', 'S'], ['123', '?']])('initials of %s are %s', (name, initials) => {
        expect(openSpoke().run(`getInitials(${JSON.stringify(name)})`)).toBe(initials);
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
