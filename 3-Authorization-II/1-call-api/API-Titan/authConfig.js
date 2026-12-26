/**
 * Who may call this BFF: only the gateway, holding a token issued to the Titan
 * app for this API. Users' own tokens are for a different audience, so they are
 * refused here even if someone reaches this port directly.
 */
const tenantId = 'e5d00c4d-eacb-4b8c-bd6e-4e57a780ce5d';
const authority = `https://login.microsoftonline.com/${tenantId}`;

module.exports = {
    appName: 'Titan',
    port: 6060, // not 6000: Chrome and Firefox block it (old X11 port)
    issuer: `${authority}/v2.0`,
    jwksUri: `${authority}/discovery/v2.0/keys`,
    audience: 'fd945bd4-347c-47ad-922e-a25f23c8e43e', // BlueFlames-Titan-BFF
    callerId: '69271258-d8bd-42d0-bed7-7079829e91a2', // the Titan app, whose credentials only Kong holds
    callerRole: 'Titan.Invoke',
};
