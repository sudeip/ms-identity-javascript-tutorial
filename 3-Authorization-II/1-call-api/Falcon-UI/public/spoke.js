/**
 * spoke.js — a BlueFlames spoke app's entire auth client (identical across
 * Titan-UI, Phoenix-UI, Falcon-UI, ...). No MSAL SDK, no client ID, no
 * scopes — a spoke only knows its own small numeric id (apps.js) and
 * AuthWeb Hub's URL (authConfig.js).
 *
 * Every time this app needs a token — first load, or a cached one expired —
 * it sends the WHOLE BROWSER to AuthWeb: /?app=<id>&return=<here>&state=<random>. AuthWeb
 * checks its own cache (or signs the user in if truly nobody has yet), then
 * bounces straight back with the token in the URL fragment (#authweb_token=
 * ...) — never sent to any server, never logged, gone from the address bar
 * the instant this script reads it.
 *
 * A copy is kept in localStorage, so every tab of this app shares it. That
 * copy counts only while its `sid` matches the shared session cookie
 * (session.js). Signing out of any app removes the cookie, and closing the
 * browser or 15 idle minutes ends it too, so this app drops its tokens the
 * next time it looks: on load, on focus, before every API call, and every
 * couple of seconds in an open tab.
 */

const SPOKE_SESSION_KEY = 'blueflames.spoke.session'; // { sid, profile, tokens: { [resourceKey]: { accessToken, idToken, username, expiresOn } } }

// Below: sessionStorage, because each belongs to one tab's own round trip.
const SPOKE_PENDING_TAB_KEY = 'blueflames.spoke.pendingTab'; // 'own' | 'graph' — which tab to resume into after a round trip
const SPOKE_PENDING_REQUEST_KEY = 'blueflames.spoke.pendingRequest'; // { state, resourceKey } — the one reply this tab is waiting for

const SPOKE_FAILED_REPLIES_KEY = 'blueflames.spoke.failedReplies'; // unusable replies in a row, to stop a redirect loop
const SPOKE_SIGNED_OUT_KEY = 'blueflames.spoke.signedOut'; // '1' = show the signed-out screen after a reload

const SPOKE_MAX_FAILED_REPLIES = 2;

let leavingPage = false; // a redirect to AuthWeb has started; ignore session changes

/** What this app has saved for the current session. Deletes anything from a session that has ended. */
function loadSpokeSession() {
    try {
        const session = JSON.parse(localStorage.getItem(SPOKE_SESSION_KEY));
        if (session && session.sid && session.sid === getActiveSessionId()) return { tokens: {}, ...session };
    } catch (error) {
        // unreadable — treat it as no session
    }
    localStorage.removeItem(SPOKE_SESSION_KEY);
    return { tokens: {} };
}

function saveSpokeSession(changes) {
    localStorage.setItem(SPOKE_SESSION_KEY, JSON.stringify({ ...loadSpokeSession(), ...changes, sid: getActiveSessionId() }));
}

/** The user's name, job title and photo (profile.js), or null if not loaded yet. */
function getSavedProfile() {
    return loadSpokeSession().profile || null;
}

function saveProfile(profile) {
    saveSpokeSession({ profile });
}

function getCachedToken(resourceKey) {
    const entry = loadSpokeSession().tokens[resourceKey];
    if (!entry) return null;
    // 60s safety margin before expiry, same idea as MSAL's own default token refresh buffer.
    if (entry.expiresOn && Date.now() > entry.expiresOn - 60000) return null;
    return entry;
}

function cacheToken(resourceKey, entry) {
    saveSpokeSession({ tokens: { ...loadSpokeSession().tokens, [resourceKey]: entry } });
}

/** 128 random bits, as hex. Works without HTTPS, unlike crypto.randomUUID(). */
function createState() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Sends the browser to AuthWeb Hub to resolve a token for `resourceKey`, remembering which tab to resume into on return. */
function goToAuthWebForToken(resourceKey, resumeTab) {
    sessionStorage.setItem(SPOKE_PENDING_TAB_KEY, resumeTab);
    const state = createState();
    sessionStorage.setItem(SPOKE_PENDING_REQUEST_KEY, JSON.stringify({ state, resourceKey }));

    const params = new URLSearchParams({ app: THIS_APP.id, return: window.location.origin + '/', state });
    if (resourceKey !== THIS_APP.resourceKey) params.set('resource', resourceKey);
    const requestUrl = `${AUTHWEB_HUB_URL}/?${params}`;
    if (typeof logNetworkEntry === 'function') {
        logNetworkEntry({ type: 'redirect', method: 'GET', url: requestUrl });
    }
    leavingPage = true;
    window.location.assign(requestUrl);
}

/** Returns the request this tab is waiting on, and forgets it: each `state` is good for one reply only. */
function takePendingRequest() {
    const raw = sessionStorage.getItem(SPOKE_PENDING_REQUEST_KEY);
    sessionStorage.removeItem(SPOKE_PENDING_REQUEST_KEY);
    try {
        return JSON.parse(raw);
    } catch (error) {
        return null;
    }
}

/**
 * Reads a token AuthWeb just handed back in the URL fragment, if any —
 * caches it and scrubs the fragment from the visible URL either way.
 *
 * Anyone can write a link with a fragment, so a reply counts only if it
 * carries the `state` this tab just generated. Otherwise a crafted link could
 * sign this browser in with someone else's token.
 * @returns {{resourceKey:string, entry:Object}|{error:string}|null}
 */
function consumeIncomingToken() {
    if (!window.location.hash) return null;

    const hash = new URLSearchParams(window.location.hash.slice(1));
    history.replaceState({}, '', window.location.pathname + window.location.search);

    const error = hash.get('authweb_error');
    const accessToken = hash.get('authweb_token');
    if (!error && !accessToken) return null;

    const pending = takePendingRequest();
    if (!pending || !pending.state || pending.state !== hash.get('state')) {
        console.error('[AuthWeb] Ignored a sign-in response this tab did not ask for.');
        return { error: 'This sign-in response was not requested by this tab. Select Sign-in to try again.' };
    }

    if (error) {
        console.error('[AuthWeb] Broker returned an error:', error);
        return { error };
    }

    const { resourceKey } = pending; // what we asked for, not what the URL claims
    const entry = {
        accessToken,
        idToken: hash.get('idToken') || null,
        username: hash.get('username') || null,
        expiresOn: Number(hash.get('expiresOn')) || null,
    };

    // The token belongs to the session it was issued in. If that has ended
    // since (signed out in another tab mid-redirect), it must not be used.
    const sameSession = Boolean(hash.get('sid')) && hash.get('sid') === getActiveSessionId();
    if (sameSession) {
        cacheToken(resourceKey, entry);
        // AuthWeb sends a Graph token along, which saves a second round trip for the profile.
        if (hash.get('graph_token')) {
            cacheToken('graphMe', {
                accessToken: hash.get('graph_token'),
                idToken: entry.idToken,
                username: entry.username,
                expiresOn: Number(hash.get('graph_expiresOn')) || null,
            });
        }
    }
    if (!sameSession || !getCachedToken(resourceKey)) return handleUnusableReply();

    sessionStorage.removeItem(SPOKE_FAILED_REPLIES_KEY);
    return { resourceKey, entry };
}

/**
 * Asking AuthWeb again normally fixes an unusable reply. If it keeps happening
 * (cookies blocked, wrong cookie domain, device clock wrong) stop, rather than
 * bouncing between the two sites forever.
 * @returns {{error:string}|null} null means "carry on and ask again"
 */
function handleUnusableReply() {
    const failures = Number(sessionStorage.getItem(SPOKE_FAILED_REPLIES_KEY)) + 1;
    if (failures < SPOKE_MAX_FAILED_REPLIES) {
        sessionStorage.setItem(SPOKE_FAILED_REPLIES_KEY, String(failures));
        return null;
    }
    sessionStorage.removeItem(SPOKE_FAILED_REPLIES_KEY);
    return { error: 'Sign-in could not be completed. Check that cookies are allowed and the device clock is right, then select Sign-in.' };
}

/**
 * Gets a token for the given resource: the cached one if still usable,
 * otherwise sends the browser to AuthWeb (which never returns here — the
 * page navigates away) and returns null.
 * @returns {{accessToken:string, idToken:string|null, username:string|null}|null}
 */
function getTokenForResource(resourceKey, resumeTab) {
    const cached = getCachedToken(resourceKey);
    if (cached) return cached;
    goToAuthWebForToken(resourceKey, resumeTab);
    return null;
}

/**
 * Signs out of every app. The cookie goes first, so all of them are signed out
 * even if AuthWeb can't be reached. AuthWeb then ends the Entra ID session, and
 * the browser stays on AuthWeb's page, so only its origin needs registering
 * for post-logout redirects.
 */
function signOutOfSpoke() {
    leavingPage = true;
    endSession();
    localStorage.removeItem(SPOKE_SESSION_KEY);
    sessionStorage.removeItem(SPOKE_PENDING_TAB_KEY);
    sessionStorage.removeItem(SPOKE_PENDING_REQUEST_KEY);
    clearNetworkLog(); // it records tokens
    window.location.assign(`${AUTHWEB_HUB_URL}/?signout=1`);
}

/**
 * The session ended, went idle or changed user, in any tab of any app. Reloads
 * rather than hiding things, so nothing of the previous user's data or tokens
 * is left in the page. A tab whose session ended then waits on a signed-out
 * screen instead of redirecting, so a row of open tabs doesn't all jump to
 * AuthWeb at once.
 */
function handleSessionChange() {
    if (leavingPage) return;
    if (getSessionState() === 'idle') {
        signOutOfSpoke();
        return;
    }
    loadSpokeSession(); // deletes the ended session's tokens and profile
    clearNetworkLog();
    if (getSessionState() === 'none') sessionStorage.setItem(SPOKE_SIGNED_OUT_KEY, '1');
    leavingPage = true;
    window.location.reload();
}

/** True once, right after handleSessionChange() reloaded a signed-out tab. */
function takeSignedOutNotice() {
    const signedOut = sessionStorage.getItem(SPOKE_SIGNED_OUT_KEY) === '1';
    sessionStorage.removeItem(SPOKE_SIGNED_OUT_KEY);
    return signedOut && getSessionState() === 'none';
}

watchSession(handleSessionChange);

// The Back button can restore this page exactly as it was, still showing the
// previous user. Reload so it re-checks the session.
window.addEventListener('pageshow', (event) => {
    if (event.persisted) window.location.reload();
});
