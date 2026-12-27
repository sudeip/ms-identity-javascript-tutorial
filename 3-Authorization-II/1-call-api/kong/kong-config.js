/**
 * Builds Kong's config, the only way in to the BFFs, from the environment
 * settings (config/).
 *
 * For each call Kong checks the USER's token (issued for the app), then swaps it
 * for the APP's own token (issued for the BFF). See blueflames_gateway_plan.md.
 */

/** Kong runs in Docker, where localhost would mean the container itself. */
const fromDocker = (url) => url.replace('//localhost', '//host.docker.internal');

function buildKongConfig(config) {
    return {
        _format_version: '3.0',

        // AuthWeb is the only client allowed to request user tokens (matched on azp).
        consumers: [{ username: 'authweb-spa', custom_id: config.hub.clientId }],

        // Every route: BFFs trust these headers, so drop any the caller sent. Runs before everything else.
        plugins: [
            {
                name: 'pre-function',
                config: { access: ['kong.service.request.clear_header("X-User-Id")\nkong.service.request.clear_header("X-User-Roles")\n'] },
            },
        ],

        services: Object.values(config.apps).map((app) => ({
            name: `${app.slug}-bff`,
            url: `${fromDocker(app.bffUrl)}/api`,
            routes: [
                {
                    name: app.slug,
                    paths: [`/${app.slug}`],
                    strip_path: true,
                    protocols: config.gatewayUrl.startsWith('https:') ? ['https'] : ['http', 'https'],
                },
            ],
            plugins: [
                {
                    name: 'cors',
                    config: { origins: [app.url], methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'], headers: ['Authorization', 'Content-Type'] },
                },
                {
                    // Check the user's token.
                    name: 'openid-connect',
                    config: {
                        issuer: `${config.authority}/v2.0/.well-known/openid-configuration`,
                        client_id: [app.appId],
                        auth_methods: ['bearer'],
                        bearer_token_param_type: ['header'],
                        audience_required: [app.appId], // issued for this app
                        scopes_claim: ['scp'],
                        scopes_required: ['access_as_user'], // a user's token, not an app's
                        consumer_claims: [['azp']], // requested by AuthWeb
                        consumer_by: ['custom_id'],
                        roles_claim: ['roles'],
                        roles_required: [`${app.rolePrefix}.Viewer`, `${app.rolePrefix}.Admin`], // either one
                        upstream_headers: [
                            { header: 'X-User-Id', path: ['oid'] },
                            { header: 'X-User-Roles', path: ['roles'] },
                        ],
                        upstream_access_token_header: null, // the user's token stops here
                    },
                },
                {
                    // Per user. The BFF can't do this itself: every call reaches it from Kong's address.
                    name: 'rate-limiting',
                    config: { minute: 100, policy: 'local', limit_by: 'header', header_name: 'X-User-Id' },
                },
                {
                    // Swap in the app's own token for the BFF. Kong caches it until it expires.
                    name: 'upstream-oauth',
                    config: {
                        client: { auth_method: 'client_secret_post' },
                        oauth: {
                            token_endpoint: `${config.authority}/oauth2/v2.0/token`,
                            grant_type: 'client_credentials',
                            client_id: app.appId,
                            client_secret: `{vault://env/${app.secretName.toLowerCase().replaceAll('_', '-')}}`,
                            scopes: [`api://${app.bffId}/.default`],
                        },
                    },
                },
            ],
        })),
    };
}

module.exports = { buildKongConfig };
