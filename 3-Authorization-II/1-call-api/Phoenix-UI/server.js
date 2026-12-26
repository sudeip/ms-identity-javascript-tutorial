const express = require('express');
const morgan = require('morgan');
const path = require('path');

const DEFAULT_PORT = process.env.PORT || 4000;

// initialize express.
const app = express();

// Configure morgan module to log all requests.
app.use(morgan('dev'));

// Where this app's API calls go: the gateway (keep in step with apiEndpoint in public/apps.js).
const API_ORIGIN = process.env.API_ORIGIN || 'http://localhost:8000';

// Content Security Policy: only the scripts listed here can run, so injected
// markup cannot execute code or send tokens elsewhere.
const contentSecurityPolicy = [
    "default-src 'none'",
    "script-src 'self' https://code.jquery.com/jquery-3.3.1.slim.min.js https://cdn.jsdelivr.net/npm/@popperjs/core@2.11.6/dist/umd/popper.min.js https://cdn.jsdelivr.net/npm/bootstrap@5.2.2/dist/js/bootstrap.bundle.min.js",
    "style-src 'self' https://cdn.jsdelivr.net/npm/bootstrap@5.2.2/dist/css/bootstrap.min.css",
    `connect-src 'self' ${API_ORIGIN} https://graph.microsoft.com`,
    "frame-ancestors 'none'",
    "img-src 'self' data:",
    "base-uri 'none'",
    "form-action 'none'",
].join('; ');

app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', contentSecurityPolicy);
    next();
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

app.listen(DEFAULT_PORT, () => {
    console.log(`Sample app listening on port ${DEFAULT_PORT}!`);
});

module.exports = app;
