/**
 * Test only: a stand-in for Entra ID, so the gateway tests need no tenant,
 * secrets or network. Signs any claims it is asked to.
 */
const http = require('http');
const crypto = require('crypto');

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** `clients` maps an app's client id to { secret, bff, role }: the one BFF it may call, as set up in Entra. */
function startFakeEntra({ port, authority, clients = {} }) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const tokenRequests = [];

    function mint(claims, signingKey = privateKey) {
        const now = Math.floor(Date.now() / 1000);
        const body = { iss: `${authority}/v2.0`, iat: now, nbf: now, exp: now + 3600, ver: '2.0', ...claims };
        const input = `${encode({ alg: 'RS256', typ: 'JWT', kid: 'test' })}.${encode(body)}`;
        return `${input}.${crypto.sign('RSA-SHA256', Buffer.from(input), signingKey).toString('base64url')}`;
    }

    const server = http.createServer((req, res) => {
        const send = (body, status = 200) => {
            res.writeHead(status, { 'content-type': 'application/json' });
            res.end(JSON.stringify(body));
        };
        let form = '';
        req.on('data', (chunk) => (form += chunk));
        req.on('end', () => {
            if (req.url.endsWith('/openid-configuration')) {
                return send({
                    issuer: `${authority}/v2.0`,
                    authorization_endpoint: `${authority}/oauth2/v2.0/authorize`,
                    token_endpoint: `${authority}/oauth2/v2.0/token`,
                    jwks_uri: `${authority}/discovery/v2.0/keys`,
                });
            }
            if (req.url.endsWith('/keys')) {
                return send({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test', use: 'sig', alg: 'RS256' }] });
            }
            if (req.url.endsWith('/token')) {
                const params = Object.fromEntries(new URLSearchParams(form));
                tokenRequests.push(params);
                const client = clients[params.client_id];
                if (!client || params.client_secret !== client.secret) return send({ error: 'invalid_client' }, 401);
                const aud = params.scope.match(/api:\/\/([^/ ]+)\/\.default/)[1];
                if (aud !== client.bff) return send({ error: 'invalid_grant' }, 400); // "Assignment required"
                return send({ token_type: 'Bearer', expires_in: 3600, access_token: mint({ aud, azp: params.client_id, roles: [client.role] }) });
            }
            return send({}, 404);
        });
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject); // such as the port being in use
        server.listen(port, () => resolve({ mint, tokenRequests, close: () => server.close() }));
    });
}

module.exports = { startFakeEntra };
