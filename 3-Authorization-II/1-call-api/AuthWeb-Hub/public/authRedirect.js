/**
 * authRedirect.js — AuthWeb Hub's MSAL plumbing.
 *
 * This is the ONE MSAL instance in the whole BlueFlames demo — no spoke app
 * (Titan-UI/Phoenix-UI/Falcon-UI) creates one of its own anymore. On load,
 * this figures out whether the browser just arrived here as:
 *   1. a fresh broker request from a spoke (?app=<id>&return=<url>&state=<random>)
 *   2. a redirect BACK from Entra ID (mid-sign-in, or mid-broker-request that
 *      needed interaction)
 *   3. a plain, direct visit to AuthWeb's own landing page
 * and routes to the right handler in broker.js.
 */

const myMSALObj = new msal.PublicClientApplication(msalConfig);

/**
 * Network log demo hook (networkLog.js): the authorize/logout redirects
 * aren't fetch() calls MSAL makes — they're full browser navigations — so
 * they can't be caught by wrapping fetch(). This custom NavigationClient
 * captures the exact URL MSAL builds right before navigating, then performs
 * the identical default navigation MSAL's own NavigationClient would have
 * done anyway — behavior is unchanged.
 */
if (typeof logNetworkEntry === 'function') {
    myMSALObj.setNavigationClient({
        navigateInternal: (url, options) => defaultMsalNavigate(url, options),
        navigateExternal: (url, options) => {
            logNetworkEntry({ type: 'redirect', method: 'GET', url });
            return defaultMsalNavigate(url, options);
        },
    });
}

function defaultMsalNavigate(url, options) {
    if (options.noHistory) {
        window.location.replace(url);
    } else {
        window.location.assign(url);
    }
    return new Promise((resolve) => setTimeout(() => resolve(true), options.timeout));
}

/**
 * Which session (session.js) the MSAL cache belongs to: { sid, homeAccountId }.
 * The cache lives in localStorage and can outlive the session, so an account
 * counts as signed in only while this matches the session cookie.
 */
const HUB_SESSION_KEY = 'authweb.session';

let leavingPage = false; // a redirect to Entra ID has started; ignore session changes until it lands

function loadHubSession() {
    try {
        return JSON.parse(localStorage.getItem(HUB_SESSION_KEY)) || {};
    } catch (error) {
        return {};
    }
}

/** The signed-in account, or null. Use this, never getAllAccounts() directly. */
function currentAccount() {
    const { sid, homeAccountId } = loadHubSession();
    if (!sid || sid !== getActiveSessionId()) return null;
    return myMSALObj.getAllAccounts().find((account) => account.homeAccountId === homeAccountId) || null;
}

/** Clears MSAL's cache through its own logout, but without navigating to Entra ID. */
function clearMsalCache(account) {
    return myMSALObj.logoutRedirect({ account, onRedirectNavigate: () => false });
}

/**
 * Called when Entra ID returns a signed-in account. The same user keeps their
 * session; anyone else gets a new one, which makes every spoke drop the
 * previous user's tokens.
 */
async function adoptAccount(account) {
    const existing = currentAccount();
    if (!existing || existing.homeAccountId !== account.homeAccountId) {
        const sid = crypto.randomUUID();
        localStorage.setItem(HUB_SESSION_KEY, JSON.stringify({ sid, homeAccountId: account.homeAccountId }));
        if (!startSession(sid)) {
            localStorage.removeItem(HUB_SESSION_KEY);
            await clearMsalCache();
            throw new Error('This browser blocked the sign-in cookie. Allow cookies for this site and try again.');
        }
    }
    for (const other of myMSALObj.getAllAccounts()) {
        if (other.homeAccountId !== account.homeAccountId) await clearMsalCache(other);
    }
}

async function startHub() {
    // Stashed before any redirect can happen: query params don't survive a
    // round trip to Entra ID and back, sessionStorage does.
    captureIncomingRequest();

    try {
        const response = await myMSALObj.handleRedirectPromise();
        if (takeSignoutRequest()) {
            await signOut();
            return;
        }
        if (response && response.account) await adoptAccount(response.account);

        if (!currentAccount()) {
            // Tokens left over from a session that ended without a sign-out:
            // the browser was closed, or the tablet sat idle. Entra ID may
            // still remember that person, so do the full sign-out. A waiting
            // app's request is kept and resumes after the next sign-in.
            if (myMSALObj.getAllAccounts().length > 0) {
                await signOut();
                return;
            }
            endSession();
        }

        // Either a fresh request, or one that was waiting on the sign-in or
        // step-up that just completed.
        const pending = takePendingBrokerRequest();
        if (pending) {
            await resolveBrokerRequest(pending);
        } else {
            renderHubLanding();
        }
    } catch (error) {
        console.error(error);
        const pending = takePendingBrokerRequest();
        if (pending) {
            sendErrorBack(pending, error.errorMessage || error.message || 'Sign-in failed');
            return;
        }
        renderHubLanding();
    }

    watchSession(handleSessionChange);
}

/** The session started, ended or changed in another tab or app, or went idle. */
async function handleSessionChange() {
    if (leavingPage) return;
    if (getSessionState() === 'idle') {
        await signOut();
        return;
    }
    if (!currentAccount()) {
        await clearMsalCache();
        const waiting = takePendingBrokerRequest();
        if (waiting) askToSignIn(waiting);
        else renderHubLanding();
        return;
    }
    const pending = takePendingBrokerRequest();
    if (pending) {
        await resolveBrokerRequest(pending); // this tab was waiting for a sign-in that happened elsewhere
    } else {
        renderHubLanding();
    }
}

function signIn() {
    leavingPage = true;
    myMSALObj.loginRedirect(loginRequest).catch((error) => {
        console.error(error);
        leavingPage = false;
    });
}

/**
 * Ends the session everywhere. Order matters: the cookie goes first, so every
 * app is signed out even if this tab is closed before Entra ID responds. Then
 * MSAL clears its cache and the page goes through Entra ID's own sign-out,
 * which ends the Entra ID session too.
 */
async function signOut() {
    leavingPage = true;
    const { homeAccountId } = loadHubSession();
    const account = myMSALObj.getAllAccounts().find((candidate) => candidate.homeAccountId === homeAccountId);
    endSession();
    localStorage.removeItem(HUB_SESSION_KEY);
    clearNetworkLog(); // it records tokens, and would otherwise be there for the next person on this tablet
    try {
        // No `account` option: that makes MSAL clear every cached account, not just one.
        await myMSALObj.logoutRedirect({
            postLogoutRedirectUri: '/',
            logoutHint: account ? account.username : undefined,
        });
    } catch (error) {
        // Most likely offline. The cache is already cleared, so this device is signed out regardless.
        console.error(error);
        leavingPage = false;
        renderHubLanding();
    }
}

// The Back button can restore this page exactly as it was, still showing the
// previous user. Reload so it re-checks the session.
window.addEventListener('pageshow', (event) => {
    if (event.persisted) window.location.reload();
});

// MSAL's silent renewal can load this page in a hidden iframe, where the parent
// page reads the result. That copy must not act on anything itself.
if (window.parent === window) startHub();
