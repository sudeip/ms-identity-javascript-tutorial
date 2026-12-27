/**
 * End-to-end gateway test: real Kong with the generated config, and the real
 * BFFs, against a stand-in for Entra ID. Needs Docker, not a tenant.
 *
 *   node --test kong/gateway.test.js
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startFakeEntra } = require('./fake-entra');

const CONTAINER = 'blueflames-gateway-test';
const ENTRA_PORT = 9400;
const KONG = 'http://127.0.0.1:8100';

// Made-up settings (config/test.json), so this never depends on a real tenant.
process.env.APP_ENV = 'test';
const settings = require('../config').loadConfig();
const { buildKongConfig } = require('./kong-config');
const TENANT = settings.tenantId;
const AUTHWEB = settings.hub.clientId;
const FOLDERS = { titan: 'API-Titan', phoenix: 'API-Phoenix', falcon: 'API-Falcon' };
const APPS = Object.values(settings.apps).map((app) => ({
    name: app.name, client: app.appId, bff: app.bffId, bffUri: app.bffIdUri, ui: app.url, port: app.bffPort,
    path: app.slug, role: app.rolePrefix, secretName: app.secretName, folder: FOLDERS[app.key],
}));
const testPort = (app) => app.port + 100; // so a running dev stack is not in the way

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const removeContainer = () => {
    try {
        docker('rm', '-f', CONTAINER);
    } catch (error) {
        // was not running
    }
};

let entra;
let dir;

before(async () => {
    const authority = `http://host.docker.internal:${ENTRA_PORT}/${TENANT}`;
    entra = await startFakeEntra({
        port: ENTRA_PORT,
        authority,
        clients: Object.fromEntries(APPS.map((app) => [app.client, { secret: `${app.name}-secret`, bff: app.bff, bffUri: app.bffUri, role: `${app.role}.Invoke` }])),
    });

    APPS.forEach((app) => {
        Object.assign(require(`../${app.folder}/authConfig`), {
            issuer: `${authority}/v2.0`,
            jwksUri: `http://localhost:${ENTRA_PORT}/keys`,
            port: testPort(app),
        });
        require(`../${app.folder}/app`);
    });

    // The real config, pointed at the stand-ins.
    dir = fs.mkdtempSync(path.join(os.homedir(), '.blueflames-gateway-test-')); // Docker Desktop can mount the home folder
    let config = JSON.stringify(buildKongConfig(settings))
        .replaceAll('https://login.microsoftonline.com', `http://host.docker.internal:${ENTRA_PORT}`);
    APPS.forEach((app) => (config = config.replace(`host.docker.internal:${app.port}`, `host.docker.internal:${testPort(app)}`)));
    fs.writeFileSync(path.join(dir, 'kong.json'), config);

    const compose = fs.readFileSync(path.join(__dirname, 'docker-compose.yml'), 'utf8');
    const image = compose.match(/image: (\S+)/)[1];
    removeContainer();
    docker('run', '-d', '--name', CONTAINER, '-p', '127.0.0.1:8100:8000', '--add-host', 'host.docker.internal:host-gateway',
        '-e', 'KONG_DATABASE=off', '-e', 'KONG_DECLARATIVE_CONFIG=/kong/kong.json', '-e', 'KONG_ADMIN_LISTEN=off',
        '-e', 'KONG_ROUTE_MATCH_CALCULATION=strict', ...APPS.flatMap((app) => ['-e', `${app.secretName}=${app.name}-secret`]),
        '-v', `${dir}:/kong:ro`, image);

    for (let attempt = 0; attempt < 100; attempt += 1) {
        try {
            await fetch(KONG);
            return;
        } catch (error) {
            await new Promise((resolve) => setTimeout(resolve, 200));
        }
    }
    throw new Error(`Kong did not start:\n${docker('logs', CONTAINER)}`);
});

after(() => {
    removeContainer();
    fs.rmSync(dir, { recursive: true, force: true });
    entra.close();
    setImmediate(() => process.exit()); // the BFF is still listening
});

const call = (path_, claims, { headers = {}, key } = {}) =>
    fetch(KONG + path_, { headers: { ...(claims && { Authorization: `Bearer ${entra.mint(claims, key)}` }), ...headers } });
const encodeRoles = (roles) => Buffer.from(JSON.stringify(roles)).toString('base64');

APPS.forEach((app) => {
    const base = `/${app.path}`;
    const [viewerRole, adminRole] = [`${app.role}.Viewer`, `${app.role}.Admin`];
    const viewer = { aud: app.client, azp: AUTHWEB, scp: 'access_as_user', oid: 'user-1', sub: 'sub-1', roles: [viewerRole] };
    const others = APPS.filter((other) => other !== app);

    test(`${app.name}: a user reaches the right BFF, which sees the right user and roles`, async () => {
        const me = await call(`${base}/me`, { ...viewer, roles: [viewerRole, adminRole] });
        assert.equal(me.status, 200);
        assert.deepEqual(await me.json(), { id: 'user-1', roles: [viewerRole, adminRole] });
        const data = await (await call(`${base}/data`, viewer)).json();
        assert.equal(data.app, app.name);
        assert.equal(data.user, 'user-1');
    });

    test(`${app.name}: the app token is requested once with its own credentials, then reused`, async () => {
        await call(`${base}/me`, { ...viewer, oid: 'user-2' });
        const requests = entra.tokenRequests.filter((request) => request.client_id === app.client);
        assert.equal(requests.length, 1);
        assert.equal(requests[0].grant_type, 'client_credentials');
        assert.equal(requests[0].scope, `${app.bffUri}/.default`);
    });

    const refused = [
        ['no token', null, 401],
        ['an expired token', { ...viewer, exp: 1 }, 401],
        ['a token from another issuer', { ...viewer, iss: 'https://evil.example/v2.0' }, 401],
        ['a user without a role', { ...viewer, roles: undefined }, 403],
        ['an ID token', { ...viewer, aud: AUTHWEB, azp: undefined, scp: undefined }, 403],
        ["an app's own token", { ...viewer, scp: undefined }, 403],
        ['a token requested by another client', { ...viewer, azp: 'another-client' }, 403],
        ...others.flatMap((other) => [
            [`a ${other.name} admin's token`, { ...viewer, aud: other.client, roles: [`${other.role}.Admin`] }, 403],
            [`a token for this app with only ${other.name} roles`, { ...viewer, roles: [`${other.role}.Admin`] }, 403],
            [`a token for ${other.name} with this app's roles`, { ...viewer, aud: other.client }, 403],
        ]),
    ];
    refused.forEach(([name, claims, status]) =>
        test(`${app.name}: Kong refuses ${name}`, async () => {
            const res = await call(`${base}/me`, claims);
            assert.equal(res.status, status, await res.text());
        })
    );

    test(`${app.name}: Kong refuses a token signed by someone else`, async () => {
        const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
        assert.equal((await call(`${base}/me`, viewer, { key: privateKey })).status, 401);
    });

    test(`${app.name}: identity headers sent by the browser are ignored`, async () => {
        const res = await call(`${base}/me`, viewer, { headers: { 'X-User-Id': 'someone-else', 'X-User-Roles': encodeRoles([adminRole]) } });
        assert.deepEqual(await res.json(), { id: 'user-1', roles: [viewerRole] });
    });

    test(`${app.name}: the BFF itself refuses user tokens and other apps' tokens`, async () => {
        const direct = (claims) =>
            fetch(`http://localhost:${testPort(app)}/api/me`, {
                headers: { Authorization: `Bearer ${entra.mint(claims)}`, 'X-User-Id': 'user-1', 'X-User-Roles': encodeRoles([adminRole]) },
            }).then((res) => res.status);
        assert.equal(await direct({ aud: app.bff, azp: app.client, roles: [`${app.role}.Invoke`] }), 200); // the check itself works
        assert.equal(await direct(viewer), 401);
        for (const other of others) {
            assert.equal(await direct({ aud: other.bff, azp: other.client, roles: [`${other.role}.Invoke`] }), 401);
            assert.equal(await direct({ aud: app.bff, azp: other.client, roles: [`${app.role}.Invoke`] }), 403);
        }
    });

    test(`${app.name}: CORS allows its own page and nothing else`, async () => {
        const allowedOrigin = async (origin) => {
            const res = await fetch(`${KONG}${base}/data`, {
                method: 'OPTIONS',
                headers: { Origin: origin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' },
            });
            return res.headers.get('access-control-allow-origin');
        };
        assert.equal(await allowedOrigin(app.ui), app.ui);
        for (const origin of ['https://evil.example', ...others.map((other) => other.ui)]) {
            assert.notEqual(await allowedOrigin(origin), origin);
        }
        // Errors need the header too, or the page cannot read them.
        const denied = await call(`${base}/me`, { ...viewer, roles: undefined }, { headers: { Origin: app.ui } });
        assert.equal(denied.headers.get('access-control-allow-origin'), app.ui);
    });

    test(`${app.name}: the rate limit is per user`, async () => {
        // A new minute part-way through would reset the count, so allow for two windows.
        const busy = { ...viewer, oid: 'busy-user' };
        // In batches, because macOS refuses connections when too many open at once.
        const statuses = [];
        while (statuses.length <= 200) {
            const batch = Array.from({ length: 20 }, () => call(`${base}/me`, busy).then((res) => res.status));
            statuses.push(...(await Promise.all(batch)));
        }
        assert.ok(statuses.includes(429));
        assert.equal((await call(`${base}/me`, { ...viewer, oid: 'quiet-user' })).status, 200);
    });
});
