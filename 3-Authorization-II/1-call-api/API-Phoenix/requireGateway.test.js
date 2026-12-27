/** The BFF must accept only the gateway's own token, whoever else can reach its port. */
const request = require('supertest');
const { startFakeEntra } = require('../kong/fake-entra');
const config = require('./authConfig');

const PORT = config.port + 3000; // differs per app, so the three suites can run together
const AUTHORITY = `http://localhost:${PORT}`;
const roles = (list) => Buffer.from(JSON.stringify(list)).toString('base64');

let entra;
let server;
beforeAll(async () => {
    entra = await startFakeEntra({ port: PORT, authority: AUTHORITY });
    Object.assign(config, { issuer: `${AUTHORITY}/v2.0`, jwksUri: `${AUTHORITY}/keys` });
    process.env.PORT = '0';
    // One server, on 127.0.0.1 only: otherwise a request can reach another process that has the same port.
    server = require('./app').listen(0, '127.0.0.1');
});
afterAll(() => {
    server.close();
    entra.close();
});

const gatewayClaims = { aud: config.audience, azp: config.callerId, roles: [config.callerRole] };
const call = (claims, headers = {}) =>
    request(server)
        .get('/api/me')
        .set({ 'X-User-Id': 'user-1', 'X-User-Roles': roles(['Titan.Viewer']), Authorization: `Bearer ${entra.mint(claims)}`, ...headers });

it("accepts the gateway's token and reads the user from its headers", async () => {
    const res = await call(gatewayClaims);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: 'user-1', roles: ['Titan.Viewer'] });
});

it.each([
    ["a user's own token", { aud: config.callerId, azp: 'authweb', scp: 'access_as_user', roles: ['Titan.Admin'] }, 401],
    ["another BFF's token", { ...gatewayClaims, aud: 'another-bff' }, 401],
    ['an expired token', { ...gatewayClaims, exp: 1 }, 401],
    ['a token from another issuer', { ...gatewayClaims, iss: 'https://evil.example' }, 401],
    ['another app as the caller', { ...gatewayClaims, azp: 'another-app' }, 403],
    ['a caller without the role', { ...gatewayClaims, roles: undefined }, 403],
])('refuses %s', async (name, claims, status) => {
    expect((await call(claims)).status).toBe(status);
});

it('refuses a missing token, or one signed by someone else', async () => {
    expect((await request(server).get('/api/me')).status).toBe(401);
    const { privateKey } = require('crypto').generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect((await call({}, { Authorization: `Bearer ${entra.mint(gatewayClaims, privateKey)}` })).status).toBe(401);
});

it.each([['missing user', { 'X-User-Id': '' }], ['unreadable roles', { 'X-User-Roles': 'Titan.Admin' }]])('refuses a %s', async (name, headers) => {
    expect((await call(gatewayClaims, headers)).status).toBe(403);
});
