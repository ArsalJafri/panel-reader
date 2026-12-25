// Creates the site on Render's free plan. Needed once: after that every push to main deploys.
// The passcode comes from this project's env file and is never printed.
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { projectRoot } from '../server/config.js';

const run = promisify(execFile);
const name = 'panel-reader';

async function render(...args) {
  try {
    const { stdout } = await run('render', [...args, '--output', 'json', '--confirm']);
    return JSON.parse(stdout);
  } catch (error) {
    // The failed command line holds the passcode, so only Render's own words are passed on.
    const words = `${error.stderr ?? ''}${error.stdout ?? ''}`.trim() || 'Render gave no reason.';
    throw new Error(words.replaceAll(process.env.PASSCODE, '[passcode]'));
  }
}

async function main() {
  process.loadEnvFile(join(projectRoot, '.env'));
  if (!process.env.PASSCODE) throw new Error('No passcode yet. Run "npm run setup" first.');

  const services = (await render('services')).map((entry) => entry.service ?? entry);
  if (services.some((service) => service.name === name)) {
    throw new Error(`Render already has a service called ${name}. Push to main to deploy it again.`);
  }

  const created = await render(
    'services', 'create',
    '--name', name,
    '--type', 'web_service',
    '--runtime', 'node',
    '--plan', 'free',
    '--region', 'oregon',
    '--repo', 'https://github.com/ArsalJafri/panel-reader',
    '--branch', 'main',
    '--build-command', 'node --version',
    '--start-command', 'node server/index.js',
    '--health-check-path', '/api/health',
    '--env-var', `PASSCODE=${process.env.PASSCODE}`,
    '--env-var', 'NODE_VERSION=24',
  );
  const service = created.service ?? created;
  console.log(`${service.id} ${service.serviceDetails?.plan ?? 'plan not reported'} ${service.serviceDetails?.url ?? ''}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
