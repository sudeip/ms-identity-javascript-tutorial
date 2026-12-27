/**
 * @jest-environment node
 *
 * Security regression tests: AuthWeb must only ever hand a token to the app
 * that asked for it. Runs the real page scripts, in page order.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const request = require('supertest');
const { JSDOM } = require('jsdom');
const app = require('./server.js');

const { loadConfig, browserScript } = require('../config');

const config = loadConfig();
const STATE = 'a'.repeat(32);
const read = (file) => (path.basename(file) === 'config.js' ? browserScript(config, null) : fs.readFileSync(path.join(__dirname, 'public', file), 'utf8'));

function openHub(query) {
    const dom = new JSDOM(read('index.html'), { url: `http://localhost:3900/${query}`, runScripts: 'outside-only' });
    const context = dom.getInternalVMContext();
    dom.window.console.error = () => {};
    const run = (code) => vm.runInContext(code, context);
    ['config.js', 'apps.js', 'authConfig.js', 'claimUtils.js', 'session.js', 'broker.js'].forEach((file) => run(read(file)));
    return { window: dom.window, run };
}

const queryFor = (params) => `?${new URLSearchParams(params)}`;

/** The request AuthWeb would act on, or null if it was rejected. */
function acceptedRequest(params) {
    const { run } = openHub(queryFor(params));
    run('captureIncomingRequest()');
    return run('takePendingBrokerRequest()');
}

describe('broker requests', () => {
    const valid = { app: '1', return: 'http://localhost:3000/', state: STATE };

    it('accepts a registered app asking for its own token', () => {
        expect(acceptedRequest(valid)).toMatchObject({ appKey: 'titanApp', resourceKey: 'titanApp', state: STATE });
    });

    it('accepts a registered app asking for Graph', () => {
        expect(acceptedRequest({ ...valid, resource: 'graphMe' })).toMatchObject({ resourceKey: 'graphMe' });
    });

    it.each([
        ['another site', { return: 'https://evil.example/' }],
        ['a look-alike host', { return: 'http://localhost:3000.evil.example/' }],
        ['a host hidden behind credentials', { return: 'http://localhost:3000@evil.example/' }],
        ["another app's origin", { return: 'http://localhost:4000/' }],
        ['a different scheme', { return: 'https://localhost:3000/' }],
        ['a javascript: URL', { return: 'javascript:alert(1)' }],
        ['a relative URL', { return: '//evil.example' }],
        ['an unknown app', { app: '99' }],
        ["another app's resource", { resource: 'phoenixApp' }],
        ['an inherited object key as resource', { resource: 'constructor' }],
        ['a short state', { state: 'abc' }],
    ])('rejects %s', (name, override) => {
        expect(acceptedRequest({ ...valid, ...override })).toBeNull();
    });

    it('rejects a request with no app or no state', () => {
        expect(acceptedRequest({ resource: 'graphMe', return: valid.return, state: STATE })).toBeNull();
        expect(acceptedRequest({ app: '1', return: valid.return })).toBeNull();
    });

    it('drops an earlier pending request when a bad one arrives', () => {
        const { window, run } = openHub(queryFor({ ...valid, return: 'https://evil.example/' }));
        window.sessionStorage.setItem('authweb.broker.pending', '{"appKey":"titanApp"}');
        run('captureIncomingRequest()');
        expect(window.sessionStorage.getItem('authweb.broker.pending')).toBeNull();
    });

    it('echoes state back, and refuses to build a reply to an unregistered origin', () => {
        const { window, run } = openHub('');
        window.good = { appKey: 'titanApp', resourceKey: 'titanApp', returnUrl: 'http://localhost:3000/', state: STATE };
        window.bad = { ...window.good, returnUrl: 'https://evil.example/' };
        const reply = new URL(run("buildReplyUrl(good, { authweb_token: 'T' })"));
        expect(reply.origin).toBe('http://localhost:3000');
        expect(new URLSearchParams(reply.hash.slice(1)).get('state')).toBe(STATE);
        expect(() => run("buildReplyUrl(bad, { authweb_token: 'T' })")).toThrow(/unregistered/);
    });
});

describe('rendering', () => {
    it('shows usernames and claims as text, never as HTML', () => {
        const { window, run } = openHub('');
        const payload = '<img src=x onerror=alert(1)>';
        window.account = { username: payload, idTokenClaims: { name: payload, custom: payload } };
        window.currentAccount = () => window.account;
        run('renderHubLanding()');
        expect(window.document.querySelector('img')).toBeNull();
        expect(window.document.getElementById('welcome-div').textContent).toContain(payload);
        expect(window.document.getElementById('table-body-div').textContent).toContain(payload);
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
