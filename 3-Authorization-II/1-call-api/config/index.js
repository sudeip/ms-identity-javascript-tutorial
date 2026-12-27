/**
 * The settings for the environment in use: tenant, app IDs, names and URLs.
 * Everything else reads them from here, so nothing is written down twice.
 *
 * Each environment is one file, config/<name>.json. `node config/use.js <name>`
 * switches; the APP_ENV variable overrides that.
 */
const fs = require('fs');
const path = require('path');

const ACTIVE_FILE = path.join(__dirname, '.active');
const DEFAULT_ENVIRONMENT = 'blueflames';
const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function activeEnvironment() {
    if (process.env.APP_ENV) return process.env.APP_ENV;
    return fs.existsSync(ACTIVE_FILE) ? fs.readFileSync(ACTIVE_FILE, 'utf8').trim() : DEFAULT_ENVIRONMENT;
}

const slugOf = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** @returns {string[]} everything wrong with an environment file, so it can be fixed in one go */
function findProblems(config) {
    const problems = [];
    const apps = Object.entries(config.apps || {});
    const value = (field) => field.split('.').reduce((object, key) => (object || {})[key], config);
    const check = (field, ok, message) => {
        if (!value(field)) problems.push(`${field} is missing`);
        else if (!ok(value(field))) problems.push(`${field} ${message}`);
    };
    const unique = (fields, what, normalise = String) => {
        const seen = {};
        fields.filter(value).forEach((field) => {
            const key = normalise(value(field));
            if (seen[key]) problems.push(`${field} has the same ${what} as ${seen[key]}`);
            else seen[key] = field;
        });
    };
    const appFields = (...names) => apps.flatMap(([key]) => names.map((name) => `apps.${key}.${name}`));

    if (apps.length === 0) problems.push('apps is missing');
    const texts = ['brand', 'hub.name', ...appFields('name', 'icon', 'colorStart', 'colorEnd', 'rolePrefix')];
    texts.forEach((field) => check(field, (text) => typeof text === 'string', 'must be text'));

    const ids = ['hub.clientId', ...appFields('appId', 'bffId')];
    ['tenantId', ...ids].forEach((field) => check(field, (id) => GUID.test(id), 'is not a valid ID'));
    unique(ids, 'ID', (id) => String(id).toLowerCase()); // a repeated ID could let one app's users into another

    // Optional: Entra's own default, api://<client id>, applies when left out.
    const uriFields = appFields('appIdUri', 'bffIdUri');
    const isIdUri = (uri) => /^(api|https):\/\/[^\s/]+(\/[^\s/]+)*$/.test(uri);
    uriFields.filter((field) => value(field) !== undefined).forEach((field) => check(field, isIdUri, 'must look like api://registration-name'));
    unique(uriFields, 'Application ID URI');

    const pages = ['hub.url', ...appFields('url')];
    const urls = [...pages, 'gatewayUrl', ...appFields('bffUrl')];
    const isOrigin = (url) => {
        try {
            return new URL(url).origin === url;
        } catch (error) {
            return false;
        }
    };
    urls.forEach((field) => check(field, isOrigin, 'must look like https://host or http://localhost:3000, with nothing after it'));
    unique(urls, 'URL');
    unique(appFields('name'), 'name', slugOf);

    const domain = config.sessionCookieDomain;
    if (domain) {
        const covered = (url) => new URL(url).hostname === domain || new URL(url).hostname.endsWith(`.${domain}`);
        pages.filter((field) => isOrigin(value(field)) && !covered(value(field))).forEach((field) => problems.push(`${field} is not under sessionCookieDomain (${domain})`));
    }
    return problems;
}

function loadConfig(environment = activeEnvironment()) {
    if (!/^[\w-]+$/.test(environment)) throw new Error(`"${environment}" is not a valid environment name`);
    const file = path.join(__dirname, `${environment}.json`);
    if (!fs.existsSync(file)) throw new Error(`There is no config/${environment}.json. Copy config/example.json to create it.`);

    let config;
    try {
        config = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        throw new Error(`config/${environment}.json is not valid JSON: ${error.message}`);
    }
    const problems = findProblems(config);
    if (problems.length > 0) throw new Error(`config/${environment}.json needs fixing:\n  - ${problems.join('\n  - ')}`);

    const apps = Object.entries(config.apps).map(([key, app], index) => {
        const slug = slugOf(app.name);
        return [key, {
            ...app,
            // Only for asking Entra for a token. The token itself always names the client ID.
            appIdUri: app.appIdUri || `api://${app.appId}`,
            bffIdUri: app.bffIdUri || `api://${app.bffId}`,
            key,
            id: index + 1, // what a spoke sends AuthWeb as ?app=<id>
            slug, // the gateway path, e.g. /titan
            resourceKey: `${key}App`,
            secretName: `${key.toUpperCase()}_APP_SECRET`, // in kong/.env.<environment>
            port: Number(new URL(app.url).port),
            bffPort: Number(new URL(app.bffUrl).port),
        }];
    });
    return {
        ...config,
        environment,
        authority: `https://login.microsoftonline.com/${config.tenantId}`,
        hub: { ...config.hub, port: Number(new URL(config.hub.url).port) },
        apps: Object.fromEntries(apps),
    };
}

/**
 * The part of the settings a page may see, served as /config.js. Entra IDs go
 * to AuthWeb only: the spokes have no use for them.
 * @param {string|null} appKey - the spoke being served, or null for AuthWeb
 */
function browserScript(config, appKey) {
    const settings = {
        environment: config.environment,
        brand: config.brand,
        sessionCookieDomain: config.sessionCookieDomain || '',
        hub: { name: config.hub.name, url: config.hub.url },
        thisApp: appKey,
        apps: Object.fromEntries(
            Object.values(config.apps).map(({ key, id, name, icon, colorStart, colorEnd, url, rolePrefix, resourceKey, slug }) => [
                key,
                { id, name, icon, colorStart, colorEnd, url, rolePrefix, resourceKey, apiEndpoint: `${config.gatewayUrl}/${slug}/data`, meEndpoint: `${config.gatewayUrl}/${slug}/me` },
            ])
        ),
    };
    if (appKey === null) {
        settings.entra = {
            clientId: config.hub.clientId,
            authority: config.authority,
            scopes: Object.fromEntries(Object.values(config.apps).map((app) => [app.resourceKey, `${app.appIdUri}/access_as_user`])),
        };
    }
    return `const APP_CONFIG = ${JSON.stringify(settings, null, 4)};\n`;
}

module.exports = { ACTIVE_FILE, activeEnvironment, loadConfig, browserScript };
