/**
 * session.js — the shared "is anyone signed in?" signal.
 *
 * localStorage and BroadcastChannel stop at one origin, so AuthWeb and the
 * spokes cannot see each other's sign-outs through them. Cookies on the parent
 * domain are visible to every subdomain, so two of them carry the signal:
 *
 *   bf_sid_<env>    a random id for the current session. Missing = signed out.
 *   bf_last_active  when the user last did something, in any app.
 *
 * Neither is a credential: they grant no access, and no API may accept them as
 * proof of identity. AuthWeb creates the session; any app may end it.
 *
 * This file is IDENTICAL in AuthWeb and every spoke. Change them together.
 */

// Parent domain shared by AuthWeb and every spoke, e.g. 'company.com'. Empty on
// localhost, where cookies already ignore the port. Set in config/.
const SESSION_COOKIE_DOMAIN = APP_CONFIG.sessionCookieDomain;

// Named per environment, so switching tenant on the same machine starts signed out.
const SESSION_ID_COOKIE = `bf_sid_${APP_CONFIG.environment}`;
const SESSION_ACTIVITY_COOKIE = 'bf_last_active';

const SESSION_IDLE_LIMIT_MS = 15 * 60 * 1000;
const SESSION_ACTIVITY_WRITE_MS = 30 * 1000; // write the activity cookie at most this often
const SESSION_POLL_MS = 2000;

/** No expiry is set, so both are session cookies: they normally go when the browser closes. */
function writeSessionCookie(name, value, extra = '') {
    const domain = SESSION_COOKIE_DOMAIN ? `; Domain=${SESSION_COOKIE_DOMAIN}` : '';
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=${value}; Path=/; SameSite=Lax${domain}${secure}${extra}`;
}

function readSessionCookie(name) {
    const entry = document.cookie.split('; ').find((cookie) => cookie.startsWith(`${name}=`));
    return entry ? entry.slice(name.length + 1) : null;
}

/** Milliseconds since the user last did something in any app. */
function getIdleTime() {
    return Date.now() - Number(readSessionCookie(SESSION_ACTIVITY_COOKIE));
}

/** @returns {'active'|'idle'|'none'} */
function getSessionState() {
    if (!readSessionCookie(SESSION_ID_COOKIE)) return 'none';
    const idleFor = getIdleTime();
    // A time well in the future means the device clock moved. Treat it as idle,
    // or the session might never time out.
    return idleFor < SESSION_IDLE_LIMIT_MS && idleFor > -60 * 1000 ? 'active' : 'idle';
}

/** The current session id, or null if nobody is signed in or the session has gone idle. */
function getActiveSessionId() {
    return getSessionState() === 'active' ? readSessionCookie(SESSION_ID_COOKIE) : null;
}

/** @returns {boolean} false if the browser refused the cookies */
function startSession(sessionId) {
    writeSessionCookie(SESSION_ACTIVITY_COOKIE, Date.now());
    writeSessionCookie(SESSION_ID_COOKIE, sessionId);
    return getActiveSessionId() === sessionId;
}

function endSession() {
    writeSessionCookie(SESSION_ID_COOKIE, '', '; Max-Age=0');
    writeSessionCookie(SESSION_ACTIVITY_COOKIE, '', '; Max-Age=0');
}

/** Records user activity. Never revives a session that has already gone idle. */
function touchSession() {
    if (getSessionState() !== 'active') return;
    if (getIdleTime() < SESSION_ACTIVITY_WRITE_MS) return;
    writeSessionCookie(SESSION_ACTIVITY_COOKIE, Date.now());
}

/**
 * Calls onChange() whenever the session starts, ends, goes idle or is replaced,
 * in any tab of any app. Also records activity on this page.
 */
function watchSession(onChange) {
    const snapshot = () => `${getSessionState()}:${readSessionCookie(SESSION_ID_COOKIE)}`;
    let last = snapshot();
    const check = () => {
        const current = snapshot();
        if (current === last) return;
        last = current;
        onChange();
    };

    setInterval(check, SESSION_POLL_MS);
    // Browsers slow timers in hidden tabs, so also check the moment one is used again.
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    if ('cookieStore' in window) window.cookieStore.addEventListener('change', check);

    ['mousedown', 'mousemove', 'keydown', 'touchstart', 'scroll'].forEach((eventName) => {
        document.addEventListener(
            eventName,
            () => {
                check(); // first, so waking an idle tab ends the session rather than extending it
                touchSession();
            },
            { passive: true }
        );
    });
}
