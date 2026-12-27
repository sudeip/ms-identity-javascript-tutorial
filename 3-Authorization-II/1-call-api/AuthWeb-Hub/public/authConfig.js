/**
 * authConfig.js — AuthWeb Hub's sign-in setup. The IDs come from
 * config/<environment>.json, by way of /config.js (server.js).
 *
 * AuthWeb is the only app that uses them. The spokes know just their own small
 * id and AuthWeb's URL, and ask AuthWeb to get a token for them.
 */
const msalConfig = {
    auth: {
        clientId: APP_CONFIG.entra.clientId, // the only client ID that ever signs a user in
        authority: APP_CONFIG.entra.authority,
        // '/', not '/redirect': redirectUri must be a page that actually calls
        // handleRedirectPromise() to process the response (authRedirect.js,
        // loaded by index.html) — redirect.html is deliberately blank and
        // loads no scripts at all, so it can't be the target here. Only
        // AuthWeb Hub's own origin needs to be registered as a redirect URI
        // in Entra at all — spokes never talk to Entra directly.
        redirectUri: '/',
        postLogoutRedirectUri: '/',
    },
    cache: {
        // localStorage, so every tab shares one sign-in. On its own that is
        // unsafe on shared tablets, because it outlives the browser. So this
        // cache only counts while the session cookie (session.js) is present
        // and active: closing the browser or 15 idle minutes ends the session,
        // and authRedirect.js then wipes this cache and signs out of Entra ID.
        cacheLocation: 'localStorage',
        storeAuthStateInCookie: false, // set this to true if you have to support IE
    },
    system: {
        loggerOptions: {
            loggerCallback: (level, message, containsPii) => {
                if (containsPii) {
                    return;
                }
                switch (level) {
                    case msal.LogLevel.Error:
                        console.error(message);
                        return;
                    case msal.LogLevel.Info:
                        console.info(message);
                        return;
                    case msal.LogLevel.Verbose:
                        console.debug(message);
                        return;
                    case msal.LogLevel.Warning:
                        console.warn(message);
                        return;
                    default:
                        return;
                }
            },
        },
    },
};

/**
 * The Entra scope for each app's own API, by `resourceKey` (apps.js), plus
 * Graph. AuthWeb never calls these APIs itself, so it needs no endpoints.
 */
const protectedResources = {
    graphMe: { scopes: ['User.Read'] },
    ...Object.fromEntries(Object.entries(APP_CONFIG.entra.scopes).map(([resourceKey, scope]) => [resourceKey, { scopes: [scope] }])),
};

/**
 * Security boundary: the ONLY places AuthWeb will ever send a token, and which
 * app each one belongs to. A token goes back only to the exact origin
 * registered for the app that asked for it. Without this, a link such as
 * /?app=1&return=https://evil.example would hand that site a signed-in user's
 * token. Each comes from the app's `url` in config/; never use wildcards.
 */
const allowedReturnOrigins = Object.fromEntries(Object.values(BLUEFLAMES_APPS).map((app) => [app.resourceKey, app.url]));

/** Resources any registered app may request, in addition to its own API. */
const sharedResources = ['graphMe'];

/**
 * AuthWeb itself never calls a protected API directly — its whole job is
 * brokering tokens for spokes — so its own sign-in only needs the OIDC
 * baseline. Every resource scope goes into extraScopesToConsent so the
 * very FIRST sign-in (wherever/whenever it happens) consents to all of them
 * in one shot — every later broker request for any spoke is then silent.
 *
 * prompt: 'select_account' — kiosk safety: Entra ID's own SSO cookie may still
 * be alive from whoever used this tablet last. Without this, clicking Sign-in
 * could silently continue AS THAT PERSON. This forces Entra's account chooser
 * instead: still one click for the same person, but an explicit choice.
 */
const loginRequest = {
    scopes: ['User.Read'],
    prompt: 'select_account',
    extraScopesToConsent: Object.keys(protectedResources)
        .filter((key) => key !== 'graphMe')
        .flatMap((key) => protectedResources[key].scopes),
};
