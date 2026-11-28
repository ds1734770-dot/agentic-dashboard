import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Where Delta keeps its own state (runs, threads, schedules, login, last agent scan).
//   DELTA_HOME=/some/folder   explicit choice
//   a git checkout (developing Delta) keeps using the project folder, as before
//   an installed copy (npm i -g / npx) uses ~/.delta, because the install folder is read-only or replaced on update
const isCheckout = fs.existsSync(path.join(ROOT, '.git'));
export const HOME_DIR = process.env.DELTA_HOME ? path.resolve(process.env.DELTA_HOME) : isCheckout ? ROOT : path.join(os.homedir(), '.delta');
export const DATA_DIR = path.join(HOME_DIR, 'data');

const port = Number(process.env.PORT || 3000);
// Only this computer can open the dashboard. Set HOST=0.0.0.0 in .env to allow other devices (then use a strong password).
const host = process.env.HOST || '127.0.0.1';

export const config = {
  port,
  host,
  publicUrl: process.env.PUBLIC_URL || `http://localhost:${port}`,
  user: process.env.DASHBOARD_USER || 'admin',
  // No built-in default password. Either DASHBOARD_PASSWORD (env) or the one chosen on first run (see auth.js).
  envPassword: process.env.DASHBOARD_PASSWORD || '',
  secret: process.env.SESSION_SECRET || '', // auth.js fills in a persisted random one when empty
  hookToken: process.env.HOOK_TOKEN || '',
  notifyWebhook: process.env.NOTIFY_WEBHOOK_URL || '',
  brokerAgent: process.env.BROKER_AGENT || '',
  dataDir: DATA_DIR,
  uploadsDir: path.join(DATA_DIR, 'uploads'),
  runsDir: process.env.RUNS_DIR || path.join(HOME_DIR, 'runs'),
  // Guard rails so agents can't loop forever or burn unlimited tokens.
  maxSubtasks: 8,
  maxInfoRequests: 2, // how many times one worker may ask the broker for info per attempt
  maxRetries: 1, // how many times the broker sends rejected work back
};
