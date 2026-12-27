/**
 * Shows or switches the environment in use:
 *   node config/use.js            what is in use, and what else there is
 *   node config/use.js <name>     switch to config/<name>.json
 */
const fs = require('fs');
const path = require('path');
const { ACTIVE_FILE, activeEnvironment, loadConfig } = require('./index');
const { missingSecrets } = require('../kong/compose');

const [name] = process.argv.slice(2);
if (!name) {
    const names = fs.readdirSync(__dirname).filter((file) => file.endsWith('.json')).map((file) => path.basename(file, '.json'));
    const active = activeEnvironment();
    names.filter((each) => !['example', 'test'].includes(each)).forEach((each) => console.log(`${each === active ? '*' : ' '} ${each}`));
} else {
    try {
        const config = loadConfig(name);
        fs.writeFileSync(ACTIVE_FILE, `${name}\n`);
        console.log(`Now using ${name}: ${config.brand} (${Object.values(config.apps).map((app) => app.name).join(', ')}), tenant ${config.tenantId}.`);
        const missing = missingSecrets(config);
        if (missing.length > 0) console.log(`Before starting Kong, add to kong/.env.${name}: ${missing.join(', ')}. See kong/.env.example.`);
        if (process.env.APP_ENV) console.log(`APP_ENV=${process.env.APP_ENV} is set, and overrides this.`);
        console.log('Restart everything for it to take effect.');
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
