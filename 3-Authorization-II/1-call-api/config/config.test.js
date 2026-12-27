/** Run with: node --test config/config.test.js */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig, browserScript } = require('./index');

/** Loads test.json with some values changed. */
function loadWith(t, change) {
    const settings = JSON.parse(fs.readFileSync(path.join(__dirname, 'test.json'), 'utf8'));
    change(settings);
    t.mock.method(fs, 'readFileSync', () => JSON.stringify(settings));
    return loadConfig('test');
}

test('the example lists every ID still to fill in', () => {
    assert.throws(() => loadConfig('example'), (error) => ['tenantId', 'hub.clientId', 'apps.titan.appId', 'apps.falcon.bffId'].every((field) => error.message.includes(`${field} is missing`)) && error.message.includes('apps.titan.appIdUri must look like'));
});

test('says what to do when the environment does not exist', () => {
    assert.throws(() => loadConfig('nowhere'), /Copy config\/example\.json/);
    assert.throws(() => loadConfig('../secrets'), /not a valid environment name/);
});

[
    ['a mistyped ID', (s) => (s.apps.titan.appId = 'abc'), /apps\.titan\.appId is not a valid ID/],
    ["another app's ID", (s) => (s.apps.falcon.appId = s.apps.titan.appId), /apps\.falcon\.appId has the same ID as apps\.titan\.appId/],
    ['the app and BFF IDs being the same', (s) => (s.apps.titan.bffId = s.apps.titan.appId), /apps\.titan\.bffId has the same ID/],
    ['an unfinished Application ID URI', (s) => (s.apps.titan.appIdUri = 'api://'), /apps\.titan\.appIdUri must look like api:\/\/registration-name/],
    ['an Application ID URI with a space', (s) => (s.apps.titan.appIdUri = 'api://a b'), /apps\.titan\.appIdUri must look like/],
    ['two apps with one Application ID URI', (s) => (s.apps.phoenix.appIdUri = s.apps.titan.appIdUri), /apps\.phoenix\.appIdUri has the same Application ID URI/],
    ['a URL with a path', (s) => (s.apps.titan.url = 'http://localhost:3000/'), /apps\.titan\.url must look like/],
    ['two apps on one URL', (s) => (s.apps.falcon.url = s.apps.titan.url), /apps\.falcon\.url has the same URL/],
    ['two apps with one name', (s) => (s.apps.falcon.name = s.apps.titan.name), /apps\.falcon\.name has the same name/],
    ['an app outside the cookie domain', (s) => (s.sessionCookieDomain = 'example.com'), /apps\.titan\.url is not under sessionCookieDomain/],
].forEach(([what, change, message]) => test(`refuses ${what}`, (t) => assert.throws(() => loadWith(t, change), message)));

test('real host names work', (t) => {
    const config = loadWith(t, (s) => {
        s.sessionCookieDomain = 'example.com';
        s.hub.url = 'https://login.example.com';
        Object.entries(s.apps).forEach(([key, app]) => (app.url = `https://${key}.example.com`));
    });
    assert.equal(config.apps.phoenix.url, 'https://phoenix.example.com');
    assert.equal(config.apps.phoenix.slug, 'maple-leaf');
});

test("asks for tokens by Application ID URI, or Entra's default when none is set", () => {
    const config = loadConfig('test');
    const page = browserScript(config, null);
    assert.match(page, /"titanApp": "api:\/\/Acme-Orchid-API\/access_as_user"/);
    assert.ok(page.includes(`"falconApp": "api://${config.apps.falcon.appId}/access_as_user"`));
});
