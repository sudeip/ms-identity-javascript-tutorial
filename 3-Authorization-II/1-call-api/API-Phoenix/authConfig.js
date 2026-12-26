/**
 * Who may call this BFF: only the gateway, holding a token issued to the Phoenix
 * app for this API. Users' own tokens are for a different audience, so they are
 * refused here even if someone reaches this port directly.
 */
const tenantId = 'e5d00c4d-eacb-4b8c-bd6e-4e57a780ce5d';
const authority = `https://login.microsoftonline.com/${tenantId}`;

module.exports = {
    appName: 'Phoenix',
    port: 5050, // not 5000: macOS AirPlay Receiver uses it
    issuer: `${authority}/v2.0`,
    jwksUri: `${authority}/discovery/v2.0/keys`,
    audience: 'c4b77e2d-0a74-417a-98ca-11b0e66a6153', // BlueFlames-Phoenix-BFF
    callerId: '58d35cac-7505-4ab4-82e0-babaa572cb21', // the Phoenix app, whose credentials only Kong holds
    callerRole: 'Phoenix.Invoke',
};
