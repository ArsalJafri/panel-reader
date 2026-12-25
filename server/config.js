import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectRoot = fileURLToPath(new URL('..', import.meta.url));

const minPasscodeLength = 16;

export function readConfig(env) {
  const passcode = env.PASSCODE ?? '';
  if (passcode.length < minPasscodeLength) {
    throw new Error(
      `PASSCODE must be set and at least ${minPasscodeLength} characters long. ` +
      'Run "npm run setup" to create a local one, or set it in the environment of the host.',
    );
  }
  const port = Number(env.PORT || 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('PORT must be a number from 0 to 65535.');
  }
  const { LIBRARY_REPO: repo, LIBRARY_TOKEN: token } = env;
  if (Boolean(repo) !== Boolean(token)) throw new Error('LIBRARY_REPO and LIBRARY_TOKEN go together.');
  if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('LIBRARY_REPO must look like owner/name.');
  return { passcode, port, vault: repo ? { repo, token } : undefined, dataDir: env.DATA_DIR ? resolve(env.DATA_DIR) : resolve(projectRoot, 'data') };
}

/** The settings of this computer. Variables already set in the environment win over the file. */
export function loadConfig() {
  const envFile = resolve(projectRoot, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  return readConfig(process.env);
}
