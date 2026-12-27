/**
 * Who may call this BFF: only the gateway, holding a token issued to this app
 * for this API. Users' own tokens are for a different audience, so they are
 * refused here even if someone reaches this port directly.
 */
const { loadConfig } = require('../config');

const config = loadConfig();
const app = config.apps.phoenix; // the one line that differs between BFFs

module.exports = {
    appName: app.name,
    port: app.bffPort,
    issuer: `${config.authority}/v2.0`,
    jwksUri: `${config.authority}/discovery/v2.0/keys`,
    audience: app.bffId,
    callerId: app.appId, // the app itself, whose credentials only Kong holds
    callerRole: `${app.rolePrefix}.Invoke`,
};
