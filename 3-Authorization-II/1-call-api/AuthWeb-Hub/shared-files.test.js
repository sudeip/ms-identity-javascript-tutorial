/**
 * @jest-environment node
 *
 * Some files are copied between apps. A copy that drifts, especially
 * session.js, would quietly break sign-out in one app, so fail loudly instead.
 */
const fs = require('fs');
const path = require('path');

const read = (app, file) => fs.readFileSync(path.join(__dirname, '..', app, file), 'utf8');
const bffFiles = ['app.js', 'routes/index.js', 'controllers/data.js', 'auth/requireGateway.js', 'requireGateway.test.js'];
const spokeFiles = fs.readdirSync(path.join(__dirname, '../Titan-UI/public'));

it.each(['session.js', 'apps.js', 'networkLog.js', 'claimUtils.js'])('%s is the same in AuthWeb and the spokes', (file) => {
    expect(read('Titan-UI', `public/${file}`)).toBe(read('AuthWeb-Hub', `public/${file}`));
});

it.each(['Phoenix-UI', 'Falcon-UI'])('%s has the same pages and tests as Titan-UI', (app) => {
    expect(fs.readdirSync(path.join(__dirname, '..', app, 'public'))).toEqual(spokeFiles);
    [...spokeFiles.map((file) => `public/${file}`), 'sample.test.js', 'security.test.js', 'session.test.js'].forEach((file) => {
        if (read(app, file) !== read('Titan-UI', file)) throw new Error(`${app}/${file} differs from Titan-UI`);
    });
    const server = (name) => read(name, 'server.js').replace(/APP_KEY = '\w+'/, '');
    expect(server(app)).toBe(server('Titan-UI'));
});

it.each(['API-Phoenix', 'API-Falcon'])('%s has the same code as API-Titan, apart from its key', (app) => {
    bffFiles.forEach((file) => expect(read(app, file)).toBe(read('API-Titan', file)));
    const authConfig = (name) => read(name, 'authConfig.js').replace(/config\.apps\.\w+/, '');
    expect(authConfig(app)).toBe(authConfig('API-Titan'));
});
