/**
 * @jest-environment node
 *
 * Security regression tests, identical across every spoke: a crafted link must
 * not be able to run code here or sign the browser in with someone else's
 * token. Runs the real page scripts, in page order.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const request = require('supertest');
const { JSDOM, CookieJar, VirtualConsole } = require('jsdom');
const app = require('./server.js');

const STATE = 'a'.repeat(32);
const SID = 'test-session';
const { loadConfig, browserScript } = require('../config');

const config = loadConfig();
const APP_KEY = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8').match(/APP_KEY = '(\w+)'/)[1];
const PORT = config.apps[APP_KEY].port;
const read = (file) => (path.basename(file) === 'config.js' ? browserScript(config, APP_KEY) : fs.readFileSync(path.join(__dirname, 'public', file), 'utf8'));

/** Opens the page as if arriving at `hash`, with `pending` as the request this tab last sent. */
function openSpoke({ hash = '', pending } = {}) {
    const cookieJar = new CookieJar();
    cookieJar.setCookieSync(`bf_sid_test=${SID}`, `http://localhost:${PORT}/`);
    cookieJar.setCookieSync(`bf_last_active=${Date.now()}`, `http://localhost:${PORT}/`);
    // The silent VirtualConsole hides jsdom's "navigation not implemented" notices.
    const dom = new JSDOM(read('index.html'), {
        url: `http://localhost:${PORT}/${hash}`,
        runScripts: 'outside-only',
        cookieJar,
        virtualConsole: new VirtualConsole(),
    });
    const { window } = dom;
    const context = dom.getInternalVMContext();
    window.fetch = () => new Promise(() => {}); // no network in tests
    if (pending) window.sessionStorage.setItem('blueflames.spoke.pendingRequest', JSON.stringify(pending));

    const scripts = [...window.document.querySelectorAll('script[src^="./"]')].map((s) => s.getAttribute('src'));
    scripts.forEach((src) => vm.runInContext(read(src), context));
    return {
        window,
        text: (id) => window.document.getElementById(id).textContent,
        tokens: () => JSON.parse(window.localStorage.getItem('blueflames.spoke.session') || '{}').tokens || {},
        ownKey: vm.runInContext('THIS_APP.resourceKey', context),
    };
}

const jwt = (claims) => ['{}', JSON.stringify(claims), ''].map((s) => Buffer.from(s).toString('base64url')).join('.');
const reply = (params) => `#${new URLSearchParams({ expiresOn: Date.now() + 3600000, state: STATE, sid: SID, ...params })}`;
const { ownKey } = openSpoke();
const pending = { state: STATE, resourceKey: ownKey };

describe('replies from AuthWeb', () => {
    it('accepts a reply to the request this tab sent, once', () => {
        const page = openSpoke({ hash: reply({ authweb_token: jwt({ aud: 'x' }), username: 'sam' }), pending });
        expect(page.tokens()[ownKey].username).toBe('sam');
        expect(page.text('welcome-div')).toBe('Welcome sam!');
        expect(page.window.location.hash).toBe('');
        expect(page.window.sessionStorage.getItem('blueflames.spoke.pendingRequest')).toBeNull();
    });

    it.each([
        ['nothing was requested', undefined, {}],
        ['state differs', pending, { state: 'b'.repeat(32) }],
        ['state is missing', pending, { state: '' }],
        ['stored state is empty too', { state: '', resourceKey: ownKey }, { state: '' }],
    ])('ignores a token when %s', (name, pendingRequest, override) => {
        const page = openSpoke({ hash: reply({ authweb_token: 'T', username: 'eve', ...override }), pending: pendingRequest });
        expect(page.tokens()).toEqual({});
        expect(page.text('own-response')).toContain('not requested by this tab');
        expect(page.window.location.hash).toBe('');
    });

    it('does not show error text from a forged link', () => {
        const page = openSpoke({ hash: '#authweb_error=Call+555-0100' });
        expect(page.window.document.body.textContent).not.toContain('555-0100');
    });

    it('files the token under the resource it asked for, not the one named in the URL', () => {
        const page = openSpoke({ hash: reply({ authweb_token: 'T', resource: 'other' }), pending });
        expect(Object.keys(page.tokens())).toEqual([ownKey]);
    });
});

describe('requests to AuthWeb', () => {
    it('sends app id, own origin and the state it stored', () => {
        const { window } = openSpoke();
        const [entry] = JSON.parse(window.sessionStorage.getItem('blueflames.networkLog'));
        const params = new URL(entry.url).searchParams;
        const stored = JSON.parse(window.sessionStorage.getItem('blueflames.spoke.pendingRequest'));
        expect(params.get('state')).toMatch(/^[0-9a-f]{32}$/);
        expect(params.get('state')).toBe(stored.state);
        expect(params.get('return')).toBe(`http://localhost:${PORT}/`);
        expect(Number(params.get('app'))).toBeGreaterThan(0);
    });
});

describe('rendering', () => {
    it('shows usernames and claims as text, never as HTML', () => {
        const payload = '<img src=x onerror=alert(1)>';
        const page = openSpoke({ hash: reply({ authweb_token: 'T', username: payload, idToken: jwt({ custom: payload }) }), pending });
        expect(page.text('welcome-div')).toBe(`Welcome ${payload}!`);
        expect(page.text('table-body-div')).toContain(payload);

        page.window.renderClaimsInto(page.window.document.getElementById('own-claims'), { custom: payload });
        expect(page.text('own-claims')).toContain(payload);
        expect(page.window.document.querySelector('img:not(#profile-photo)')).toBeNull();
    });
});

describe('content security policy', () => {
    it('is sent, without unsafe-inline, and the page has no inline code', async () => {
        const res = await request(app).get('/');
        expect(res.headers['content-security-policy']).toContain("default-src 'none'");
        expect(res.headers['content-security-policy']).not.toContain('unsafe');
        expect(res.text).not.toMatch(/\son\w+=|\sstyle=|<script(?![^>]*\ssrc=)/);
    });
});
