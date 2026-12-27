const express = require('express');
const morgan = require('morgan');
const path = require('path');

const { loadConfig, browserScript } = require('../config');

const config = loadConfig();
const port = process.env.PORT || config.hub.port;

// initialize express.
const app = express();

// Configure morgan module to log all requests.
app.use(morgan('dev'));

// Content Security Policy: only the scripts listed here can run, so injected
// markup cannot execute code or send tokens elsewhere.
// frame-src/frame-ancestors allow 'self' and Entra ID because MSAL's silent
// renewal can load Entra in a hidden iframe that redirects back to this page.
const contentSecurityPolicy = [
    "default-src 'none'",
    "script-src 'self' https://alcdn.msauth.net/browser/2.31.0/js/msal-browser.js https://code.jquery.com/jquery-3.3.1.slim.min.js https://cdn.jsdelivr.net/npm/@popperjs/core@2.11.6/dist/umd/popper.min.js https://cdn.jsdelivr.net/npm/bootstrap@5.2.2/dist/js/bootstrap.bundle.min.js",
    "style-src 'self' https://cdn.jsdelivr.net/npm/bootstrap@5.2.2/dist/css/bootstrap.min.css",
    "connect-src 'self' https://login.microsoftonline.com",
    "frame-src 'self' https://login.microsoftonline.com",
    "frame-ancestors 'self'",
    "img-src 'self' data:",
    "base-uri 'none'",
    "form-action 'none'",
].join('; ');

app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', contentSecurityPolicy);
    next();
});

// This environment's names, URLs and Entra IDs (config/). None of these are secret.
app.get('/config.js', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.type('application/javascript').send(browserScript(config, null));
});

// Setup app folders.
// no-store: this is an actively-edited demo — without this, a browser tab
// left open across edits can silently keep serving a stale cached
// index.html/broker.js/etc. (express.static sends no cache headers by
// default, so browsers are free to heuristically cache anyway), making a
// real code change look like it "isn't taking effect."
app.use(express.static('public', { setHeaders: (res) => res.setHeader('Cache-Control', 'no-store') }));

// set up a route for redirect.html — MSAL's redirectUri target
app.get('/redirect', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname + '/public/redirect.html'));
});

// Every other path (/, /?app=1&return=..., /?signout=1, ...) is the broker/
// landing page — always index.html; broker.js reads the query string itself.
app.get('/', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname + '/public/index.html'));
});

app.listen(port, () => {
    console.log(`${config.hub.name} listening on port ${port} (${config.environment})`);
});

module.exports = app;
