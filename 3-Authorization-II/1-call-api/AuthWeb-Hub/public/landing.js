/**
 * landing.js — wires up AuthWeb Hub's own page. Kept out of index.html because
 * the Content Security Policy (server.js) blocks inline scripts and handlers.
 */

document.getElementById('app-navbar-brand').addEventListener('click', (event) => event.preventDefault());
document.getElementById('signIn').addEventListener('click', () => signIn());
document.getElementById('signOut').addEventListener('click', () => signOut());
document.getElementById('clear-network-log').addEventListener('click', () => clearNetworkLog());

// Populate the "open a spoke app" links from apps.js — nothing here is per-app hardcoded.
const spokeLinksEl = document.getElementById('spoke-links');
Object.values(BLUEFLAMES_APPS).forEach((app) => {
    const link = document.createElement('a');
    link.href = `http://localhost:${app.port}/`;
    link.className = 'spoke-link';
    link.style.background = `linear-gradient(90deg, ${app.colorStart}, ${app.colorEnd})`;
    link.textContent = `${app.icon} Open ${app.name} →`;
    spokeLinksEl.appendChild(link);
});
