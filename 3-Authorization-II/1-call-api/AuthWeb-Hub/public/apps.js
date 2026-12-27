/**
 * apps.js — the app list, built from /config.js (IDENTICAL in AuthWeb-Hub and
 * every spoke). Names, colours and URLs live in config/<environment>.json, and
 * nowhere else in the codebase.
 *
 * `id` is the small number a spoke passes to AuthWeb Hub as `?app=<id>` when it
 * needs a token; `resourceKey` is how both sides name that app's own API.
 * `apiEndpoint` and `meEndpoint` go through the Kong gateway (kong/), never
 * straight to a BFF. `meEndpoint` returns the user's roles in that app.
 */
const AUTHWEB_HUB_URL = APP_CONFIG.hub.url;
const BLUEFLAMES_APPS = APP_CONFIG.apps;
const BLUEFLAMES_APPS_BY_ID = Object.fromEntries(Object.values(BLUEFLAMES_APPS).map((app) => [app.id, app]));

// Spokes only: which of the apps above is "this app". Null on AuthWeb Hub.
const THIS_APP = APP_CONFIG.thisApp ? BLUEFLAMES_APPS[APP_CONFIG.thisApp] : null;
const OTHER_APPS = Object.values(BLUEFLAMES_APPS).filter((app) => app !== THIS_APP);

/** Fills in every element marked data-name="brand", "hub", "app" and so on. */
function fillNames() {
    const names = { brand: APP_CONFIG.brand, hub: APP_CONFIG.hub.name };
    if (THIS_APP) Object.assign(names, { app: THIS_APP.name, appId: THIS_APP.id, appHost: new URL(THIS_APP.url).host });
    document.querySelectorAll('[data-name]').forEach((element) => {
        element.textContent = names[element.dataset.name];
    });
}
