/**
 * ui-identity.js — applies apps.js's registry to the page.
 *
 * This is what makes index.html/switcher.js truly identical across every
 * BlueFlames UI app: this file reads THIS_APP/OTHER_APPS (apps.js) and fills
 * in the name/icon/color/links, so nothing else needs per-app editing.
 */

const appGradient = `linear-gradient(90deg, ${THIS_APP.colorStart}, ${THIS_APP.colorEnd})`;

document.title = THIS_APP.name;
fillNames();
document.getElementById('app-navbar').style.background = appGradient;
document.getElementById('app-navbar-brand').textContent = `${THIS_APP.icon} ${THIS_APP.name}`;
document.getElementById('hub-link').href = `${AUTHWEB_HUB_URL}/`;

// One "Open <App> App" link per sibling, inserted before the Sign-in button.
const crossAppLinksEl = document.getElementById('cross-app-links');
OTHER_APPS.forEach((app) => {
    const link = document.createElement('a');
    link.href = `${app.url}/`;
    link.className = 'btn btn-outline-light me-2';
    link.textContent = `${app.icon} Open ${app.name} App →`;
    crossAppLinksEl.appendChild(link);
});

// Default (pre-interaction) brand banner + button/tab labels for "this app".
document.getElementById('brand-icon').textContent = THIS_APP.icon;
document.getElementById('brand-banner').style.background = appGradient;
document.getElementById('own-tab-btn').textContent = `${THIS_APP.icon} ${THIS_APP.name}`;

// "Get <App> Data" button: same gradient as the banner, not Bootstrap's
// generic blue btn-primary — this is the app's own action, so it gets the
// app's own color. Border matches too so it doesn't show a mismatched blue
// outline on hover/focus. The Graph button stays a neutral outline, since
// it represents a different identity (Microsoft Graph), not "this app".
const ownBtn = document.getElementById('own-btn');
ownBtn.textContent = `${THIS_APP.icon} Get ${THIS_APP.name} Data`;
ownBtn.style.background = appGradient;
ownBtn.style.borderColor = THIS_APP.colorStart;
