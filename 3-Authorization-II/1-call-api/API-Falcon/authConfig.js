/**
 * Who may call this BFF: only the gateway, holding a token issued to the Falcon
 * app for this API. Users' own tokens are for a different audience, so they are
 * refused here even if someone reaches this port directly.
 */
const tenantId = 'e5d00c4d-eacb-4b8c-bd6e-4e57a780ce5d';
const authority = `https://login.microsoftonline.com/${tenantId}`;

module.exports = {
    appName: 'Falcon',
    port: 7070,
    issuer: `${authority}/v2.0`,
    jwksUri: `${authority}/discovery/v2.0/keys`,
    audience: 'dbc59f6b-7026-4dcb-bc17-e90c12141137', // BlueFlames-Falcon-BFF
    callerId: '07b9051c-9b0c-4370-b53b-89c430ad1c9e', // the Falcon app, whose credentials only Kong holds
    callerRole: 'Falcon.Invoke',
};
