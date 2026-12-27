/**
 * Runs the local gateway for the environment in use (config/):
 *   node kong/compose.js up
 *   node kong/compose.js down
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { loadConfig } = require('../config');
const { buildKongConfig } = require('./kong-config');

const secretsFile = (config) => path.join(__dirname, `.env.${config.environment}`);

/** Names only: the values are never read out or printed. */
function missingSecrets(config) {
    const file = secretsFile(config);
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    return Object.values(config.apps).map((app) => app.secretName).filter((name) => !new RegExp(`^${name}=[^\\s#]`, 'm').test(text));
}

function run(command) {
    const args = ['compose'];
    if (command === 'up') {
        const config = loadConfig();
        const missing = missingSecrets(config);
        if (missing.length > 0) throw new Error(`Add to kong/.env.${config.environment}: ${missing.join(', ')}. See kong/.env.example.`);
        fs.writeFileSync(path.join(__dirname, 'kong.generated.json'), JSON.stringify(buildKongConfig(config), null, 2));
        console.log(`Starting Kong for ${config.environment}`);
        // Recreate, or Kong could keep running the previous environment's config.
        args.push('--env-file', secretsFile(config), 'up', '--force-recreate');
    } else if (command === 'down') {
        args.push('down');
    } else {
        throw new Error('Usage: node kong/compose.js up|down');
    }
    const child = spawn('docker', args, { cwd: __dirname, stdio: 'inherit' });
    ['SIGINT', 'SIGTERM', 'SIGHUP'].forEach((signal) => process.on(signal, () => child.kill(signal)));
    child.on('error', (error) => console.error(`Could not run Docker: ${error.message}`));
    child.on('exit', (code) => (process.exitCode = code ?? 1));
}

if (require.main === module) {
    try {
        run(process.argv[2]);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

module.exports = { missingSecrets };
