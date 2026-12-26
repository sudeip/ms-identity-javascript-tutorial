/**
 * idleLogout.js — warns before an idle session ends.
 *
 * Frontline workers on a shared tablet won't always remember to tap
 * "Sign-out (End Shift)" before walking away. After 15 minutes without
 * activity in ANY app, session.js reports the session as idle and spoke.js
 * signs out fully, Entra ID included. This file only shows the countdown.
 *
 * It reads the shared activity cookie rather than timing this tab, so working
 * in one app keeps the others signed in.
 */

const IDLE_WARNING_MS = 60 * 1000; // how long before sign-out the warning appears

function createIdleWarningBanner() {
    const banner = document.createElement('div');
    banner.id = 'idle-warning-banner';
    banner.className = 'idle-warning-banner d-none';
    banner.innerHTML = `⏱️ You'll be signed out due to inactivity in <strong id="idle-countdown"></strong>s — tap anywhere to stay signed in.`;
    document.body.appendChild(banner);
    return banner;
}

const idleWarningBanner = createIdleWarningBanner();
const idleCountdownEl = document.getElementById('idle-countdown');

function updateIdleWarning() {
    const timeLeft = SESSION_IDLE_LIMIT_MS - getIdleTime();
    const showWarning = getSessionState() === 'active' && timeLeft <= IDLE_WARNING_MS;
    idleWarningBanner.classList.toggle('d-none', !showWarning);
    if (showWarning) idleCountdownEl.textContent = Math.ceil(timeLeft / 1000);
}

setInterval(updateIdleWarning, 1000);
