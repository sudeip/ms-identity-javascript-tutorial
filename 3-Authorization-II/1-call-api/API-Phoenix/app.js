/**
 * A BlueFlames BFF. This code is identical in API-Titan, API-Phoenix and
 * API-Falcon; only authConfig.js differs. Reached only through the Kong gateway
 * (kong/kong.yaml), which checks the user and handles CORS and rate limits. No
 * CORS here on purpose: browsers never call this directly.
 */
const express = require('express');
const morgan = require('morgan');

const authConfig = require('./authConfig');
const { requireGateway } = require('./auth/requireGateway');
const router = require('./routes/index');

const app = express();

app.use(express.json());
app.use(morgan('dev'));

app.use('/api', requireGateway(authConfig), router);

// Details go to the log, not to the caller.
app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
});

const port = process.env.PORT || authConfig.port;

app.listen(port, () => {
    console.log(`${authConfig.appName} BFF listening on port ${port}`);
});

module.exports = app;
