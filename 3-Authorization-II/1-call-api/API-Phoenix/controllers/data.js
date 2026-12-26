const { appName } = require('../authConfig');

/** Shows who the gateway says is calling. */
exports.getData = (req, res) => {
    res.json({
        app: appName,
        message: `Hello from ${appName} BFF, via the gateway`,
        user: req.user.id,
        time: new Date().toISOString(),
    });
};

/**
 * What the signed-in user may do in this app, for showing and hiding UI. The
 * gateway has already checked these roles. Fine-grained permissions from the
 * database (such as which stores) belong here too, looked up by req.user.id.
 */
exports.getMe = (req, res) => {
    res.json({ id: req.user.id, roles: req.user.roles });
};
