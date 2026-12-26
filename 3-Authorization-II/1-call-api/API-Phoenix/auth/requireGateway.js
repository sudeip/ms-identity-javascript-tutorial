const { createRemoteJWKSet, jwtVerify, errors } = require('jose');

/**
 * Accepts a request only if it carries the gateway's token for this BFF.
 *
 * That token is also why the X-User-* headers can be trusted: only Kong can
 * obtain it, and Kong sets those headers itself after checking the user.
 *
 * Sets req.user = { id, roles }.
 */
function requireGateway({ issuer, jwksUri, audience, callerId, callerRole }) {
    const keys = createRemoteJWKSet(new URL(jwksUri));

    return async (req, res, next) => {
        const [scheme, token] = (req.get('authorization') || '').split(' ');
        if (scheme.toLowerCase() !== 'bearer' || !token) return res.status(401).json({ error: 'Unauthorized' });

        let claims;
        try {
            ({ payload: claims } = await jwtVerify(token, keys, { issuer, audience, algorithms: ['RS256'], requiredClaims: ['exp'] }));
        } catch (error) {
            // Not being able to fetch Entra's keys is our problem, not a bad token.
            if (!(error instanceof errors.JOSEError) || error instanceof errors.JWKSTimeout) return next(error);
            console.warn(`Token refused: ${error.message}`);
            return res.status(401).json({ error: 'Unauthorized' });
        }

        const fromGateway = claims.azp === callerId && (claims.roles || []).includes(callerRole);
        const userId = req.get('x-user-id');
        const roles = parseRoles(req.get('x-user-roles'));
        if (!fromGateway || !userId || !roles) return res.status(403).json({ error: 'Forbidden' });

        req.user = { id: userId, roles };
        next();
    };
}

/** Kong sends a list claim as Base64-encoded JSON. Returns null if it is missing or malformed. */
function parseRoles(header) {
    try {
        const roles = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
        return Array.isArray(roles) && roles.every((role) => typeof role === 'string') ? roles : null;
    } catch (error) {
        return null;
    }
}

module.exports = { requireGateway };
