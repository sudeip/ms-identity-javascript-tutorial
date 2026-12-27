/**
 * broker.js — AuthWeb Hub's actual job: given a spoke's request (either its
 * numeric appId, or a named resource like Graph) and a return URL, resolve a
 * token using AuthWeb's OWN signed-in session/cache and hand it back.
 *
 * A spoke never holds Entra config of its own — every time it needs a token
 * it sends the whole browser here:
 *
 *   GET /?app=<id>&return=<spoke's own URL>&state=<random>                    (a spoke's own API)
 *   GET /?app=<id>&resource=graphMe&return=<spoke's own URL>&state=<random>   (Microsoft Graph)
 *
 * `return` must be on the origin registered for that app (authConfig.js's
 * allowedReturnOrigins), and `state` is echoed back untouched so the spoke can
 * tell a reply to its own request from a forged link.
 *
 * This page then:
 *   1. tries to resolve that request SILENTLY against AuthWeb's own session
 *      (acquireTokenSilent) — falling back to a real sign-in only if nobody
 *      is signed in yet, or Entra ID genuinely requires interaction.
 *   2. redirects straight back to the spoke with the token in the URL
 *      FRAGMENT (#authweb_token=...). Fragments are never sent over the
 *      network and never logged by any server — a deliberate choice over
 *      putting the token in a query string (see the demo plan's Architecture
 *      section for the alternative — a one-time code + server exchange —
 *      and why this simpler option is fine for AuthWeb Hub's job here).
 */

const BROKER_PENDING_KEY = 'authweb.broker.pending'; // { appKey, resourceKey, returnUrl, state }
const BROKER_SIGNOUT_KEY = 'authweb.broker.signout'; // '1' | absent

/**
 * Checks a broker request against the allow-list. Applied when a request
 * arrives AND again right before anything is sent back.
 */
function isAllowedBrokerRequest(request) {
    if (!request || !Object.hasOwn(allowedReturnOrigins, request.appKey)) return false;
    if (request.resourceKey !== request.appKey && !sharedResources.includes(request.resourceKey)) return false;
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(request.state || '')) return false;
    try {
        // Compare parsed origins, never string prefixes: "http://localhost:3000.evil.example" must not pass.
        return new URL(request.returnUrl).origin === allowedReturnOrigins[request.appKey];
    } catch (error) {
        return false; // not an absolute URL
    }
}

/**
 * Reads a broker request off the CURRENT URL — only meaningful on a fresh, non-redirect arrival.
 * @returns {Object|null} null if this isn't an allowed broker request
 */
function parseIncomingBrokerRequest(params) {
    const app = BLUEFLAMES_APPS_BY_ID[Number(params.get('app'))];
    if (!app) return null;

    const request = {
        appKey: app.resourceKey,
        resourceKey: params.get('resource') || app.resourceKey,
        returnUrl: params.get('return'),
        state: params.get('state'),
    };
    return isAllowedBrokerRequest(request) ? request : null;
}

let brokerRequestRejected = false; // shown on the landing page — never redirected anywhere

/**
 * Stashes a fresh arrival's broker/signout request (if any) into
 * sessionStorage and strips it from the visible URL — called once, before
 * handleRedirectPromise() runs, so the request survives a possible
 * loginRedirect() round trip to Entra ID and back.
 */
function captureIncomingRequest() {
    const params = new URLSearchParams(window.location.search);
    let handled = false;

    if (params.has('return')) {
        const request = parseIncomingBrokerRequest(params);
        if (request) {
            sessionStorage.setItem(BROKER_PENDING_KEY, JSON.stringify(request));
        } else {
            console.error('[AuthWeb] Rejected a token request that does not match a registered app.');
            sessionStorage.removeItem(BROKER_PENDING_KEY);
            brokerRequestRejected = true;
        }
        handled = true;
    }

    if (params.get('signout') === '1') {
        sessionStorage.setItem(BROKER_SIGNOUT_KEY, '1');
        handled = true;
    }

    if (handled) {
        history.replaceState({}, '', window.location.pathname);
    }
}

function takePendingBrokerRequest() {
    const raw = sessionStorage.getItem(BROKER_PENDING_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(BROKER_PENDING_KEY);
    try {
        return JSON.parse(raw);
    } catch (error) {
        return null;
    }
}

function takeSignoutRequest() {
    if (sessionStorage.getItem(BROKER_SIGNOUT_KEY) !== '1') return false;
    sessionStorage.removeItem(BROKER_SIGNOUT_KEY);
    return true;
}

/** Builds the URL that carries a reply back to a spoke. Throws rather than ever building one for an unregistered origin. */
function buildReplyUrl(request, reply) {
    if (!isAllowedBrokerRequest(request)) {
        throw new Error('Refusing to reply to an unregistered return URL');
    }
    const url = new URL(request.returnUrl);
    url.hash = new URLSearchParams({ ...reply, state: request.state }).toString();
    return url.toString();
}

/** @param {Object|null} graphResult - sent along so the spoke needs no second round trip for the user's profile */
function sendTokenBack(request, result, graphResult) {
    const replyUrl = buildReplyUrl(request, {
        sid: getActiveSessionId(),
        authweb_token: result.accessToken,
        resource: request.resourceKey,
        idToken: result.idToken || '',
        username: (result.account && result.account.username) || '',
        expiresOn: result.expiresOn ? String(result.expiresOn.getTime()) : '',
        ...(graphResult && {
            graph_token: graphResult.accessToken,
            graph_expiresOn: graphResult.expiresOn ? String(graphResult.expiresOn.getTime()) : '',
        }),
    });
    console.log(`[AuthWeb] Handing "${request.resourceKey}" token back to ${new URL(replyUrl).origin}`);
    window.location.replace(replyUrl);
}

function sendErrorBack(request, message) {
    window.location.replace(buildReplyUrl(request, { authweb_error: message }));
}

/**
 * Resolves one broker request end to end. Either:
 *   - hands a token straight back (silent success), or
 *   - navigates away (to sign in, or to step up for consent/MFA) — in which
 *     case authRedirect.js resumes this same call after the round trip, or
 *   - shows AuthWeb's own landing page with a Sign-in button, if nobody is
 *     signed in.
 */
async function resolveBrokerRequest(request) {
    const { resourceKey } = request;
    const resource = protectedResources[resourceKey];
    if (!resource) {
        sendErrorBack(request, `${APP_CONFIG.hub.name} doesn't know resource "${resourceKey}"`);
        return;
    }

    const account = currentAccount();
    if (!account) {
        askToSignIn(request);
        return;
    }
    const sessionId = getActiveSessionId();

    try {
        const result = await myMSALObj.acquireTokenSilent({ scopes: resource.scopes, account });
        const graphResult = resourceKey === 'graphMe' ? null : await acquireGraphToken(account);

        // Someone may have signed out, or switched user, in another tab meanwhile.
        if (getActiveSessionId() !== sessionId) {
            askToSignIn(request);
            return;
        }
        console.log(`[AuthWeb] Silent token acquired for "${resourceKey}".`);
        touchSession();
        sendTokenBack(request, result, graphResult);
    } catch (error) {
        if (error instanceof msal.InteractionRequiredAuthError) {
            console.warn(`[AuthWeb] Silent acquisition needs interaction — redirecting to Entra ID: ${error.errorMessage}`);
            sessionStorage.setItem(BROKER_PENDING_KEY, JSON.stringify(request));
            leavingPage = true;
            myMSALObj.acquireTokenRedirect({ scopes: resource.scopes, account });
            return;
        }
        sendErrorBack(request, error.errorMessage || error.message);
    }
}

/** Best effort: the profile is optional, so a failure here must not block the app's own token. */
async function acquireGraphToken(account) {
    try {
        return await myMSALObj.acquireTokenSilent({ scopes: protectedResources.graphMe.scopes, account });
    } catch (error) {
        console.warn('[AuthWeb] No Graph token this time:', error.errorMessage || error.message);
        return null;
    }
}

/** Keeps the request, so it resumes as soon as someone signs in — here or in another tab. */
function askToSignIn(request) {
    sessionStorage.setItem(BROKER_PENDING_KEY, JSON.stringify(request));
    renderHubLanding({ brokeringFor: request.resourceKey });
}

/** Renders AuthWeb Hub's own landing page — direct visits, and the "please sign in" state mid-broker-request. */
function renderHubLanding({ brokeringFor } = {}) {
    const signInBtn = document.getElementById('signIn');
    const signOutBtn = document.getElementById('signOut');
    const welcomeEl = document.getElementById('welcome-div');
    const titleEl = document.getElementById('title-div');
    const brokerNoteEl = document.getElementById('broker-note');
    const idTokenPanel = document.getElementById('id-token-panel');

    const activeAccount = currentAccount();

    if (brokeringFor) {
        const app = Object.values(BLUEFLAMES_APPS).find((a) => a.resourceKey === brokeringFor);
        brokerNoteEl.textContent = `${app ? app.name : 'An app'} is waiting for a token — sign in to continue.`;
        brokerNoteEl.classList.remove('d-none');
    } else if (brokerRequestRejected) {
        brokerNoteEl.textContent = `This sign-in link was rejected because it did not come from a registered ${APP_CONFIG.brand} app. Open the app directly instead.`;
        brokerNoteEl.classList.remove('d-none');
    } else {
        brokerNoteEl.classList.add('d-none');
    }

    if (activeAccount) {
        signInBtn.classList.add('d-none');
        signOutBtn.classList.remove('d-none');
        titleEl.classList.add('d-none');
        welcomeEl.classList.remove('d-none');
        welcomeEl.textContent = `Welcome ${activeAccount.username}! ${APP_CONFIG.hub.name} is holding your session — every ${APP_CONFIG.brand} app borrows a token from here.`;
        idTokenPanel.classList.remove('d-none');
        renderIdToken(activeAccount);
    } else {
        signInBtn.classList.remove('d-none');
        signOutBtn.classList.add('d-none');
        titleEl.classList.remove('d-none');
        welcomeEl.classList.add('d-none');
        idTokenPanel.classList.add('d-none');
    }
}

function renderIdToken(account) {
    const tableBody = document.getElementById('table-body-div');
    const tableDiv = document.getElementById('table-div');
    tableBody.replaceChildren();
    tableDiv.classList.remove('d-none');

    const claims = createClaimsTable(account.idTokenClaims || {});
    Object.keys(claims).forEach((key) => {
        const row = tableBody.insertRow(0);
        claims[key].forEach((text) => {
            row.insertCell().textContent = text;
        });
    });
}
