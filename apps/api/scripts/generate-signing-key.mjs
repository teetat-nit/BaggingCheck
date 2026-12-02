// Prints a new ES256 (P-256) private key for AUTH_LOCAL_SIGNING_KEY, as a single line with
// literal \n so it can be pasted into Secrets Manager or a local .env. Never commit the output.
import { generateKeyPairSync } from 'node:crypto';

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString().trim();
const oneLine = pem.split('\n').join(String.raw`\n`);
process.stdout.write(`AUTH_LOCAL_SIGNING_KEY="${oneLine}"\n`);
