const express = require('express');
const morgan = require('morgan');
const path = require('path');

// The one line that differs between spokes: which app in config/<environment>.json this is.
const APP_KEY = 'phoenix';

const { loadConfig, browserScript } = require('../config');

const config = loadConfig();
const thisApp = config.apps[APP_KEY];
const port = process.env.PORT || thisApp.port;

// initialize express.
const app = express();

// Configure morgan module to log all requests.
app.use(morgan('dev'));

// Content Security Policy: only the scripts listed here can run, so injected
// markup cannot execute code or send tokens elsewhere.
const contentSecurityPolicy = [
    "default-src 'none'",
    "script-src 'self' https://code.jquery.com/jquery-3.3.1.slim.min.js https://cdn.jsdelivr.net/npm/@popperjs/core@2.11.6/dist/umd/popper.min.js https://cdn.jsdelivr.net/npm/bootstrap@5.2.2/dist/js/bootstrap.bundle.min.js",
    "style-src 'self' https://cdn.jsdelivr.net/npm/bootstrap@5.2.2/dist/css/bootstrap.min.css",
    `connect-src 'self' ${config.gatewayUrl} https://graph.microsoft.com`,
    "frame-ancestors 'none'",
    "img-src 'self' data:",
    "base-uri 'none'",
    "form-action 'none'",
].join('; ');

app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', contentSecurityPolicy);
    next();
});

// This environment's names and URLs (config/). Holds no Entra IDs.
app.get('/config.js', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.type('application/javascript').send(browserScript(config, APP_KEY));
});

// Setup app folders.
// no-store: this is an actively-edited demo — without this, a browser tab
// left open across edits can silently keep serving a stale cached
// index.html/switcher.js/etc. (express.static sends no cache headers by
// default, so browsers are free to heuristically cache anyway), making a
// real code change look like it "isn't taking effect."
app.use(express.static('public', { setHeaders: (res) => res.setHeader('Cache-Control', 'no-store') }));

// No /redirect route here — a spoke app never talks to Entra ID directly, so
// it never needs an MSAL redirectUri of its own. Only AuthWeb Hub's origin
// is registered as a redirect URI in Entra.

// Set up a route for index.html
app.get('/', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname + '/index.html'));
});

app.listen(port, () => {
    console.log(`${thisApp.name} listening on port ${port} (${config.environment})`);
});

module.exports = app;
