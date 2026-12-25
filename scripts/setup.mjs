// Creates the local settings file with a new passcode. Usage: npm run setup
import { randomInt } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { projectRoot } from '../server/config.js';

// No i, l, o or u, which are easy to misread. 20 characters of 32 make 100 bits.
const alphabet = '0123456789abcdefghjkmnpqrstvwxyz';
const group = () => Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join('');
const passcode = Array.from({ length: 4 }, group).join('-');

const file = resolve(projectRoot, process.argv[2] ?? '.env');
try {
  writeFileSync(file, `PASSCODE=${passcode}\n`, { flag: 'wx', mode: 0o600 });
  console.log(`Created ${file}\nOpen it to see your passcode.`);
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.error(`${file} already exists and was left as it is.`);
  process.exitCode = 1;
}
