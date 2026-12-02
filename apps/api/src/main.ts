import { existsSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { createApp } from './bootstrap.js';
import { loadConfig } from './config/app-config.js';

// Local / container entry point. On AWS Lambda (M6) a separate lambda.ts reuses createApp()
// and gets its config from the function environment + Secrets Manager, never from a file.
if (existsSync('.env')) process.loadEnvFile('.env');

const config = loadConfig();
const app = await createApp(config);
await app.listen(config.port);
new Logger('Bootstrap').log(`BagCheck API listening on :${config.port} (${config.nodeEnv})`);
