import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const port = Number(process.env.PORT || 3000);
// Only this computer can open the dashboard. Set HOST=0.0.0.0 in .env to allow other devices (then use a strong password).
const host = process.env.HOST || '127.0.0.1';
const DEFAULT_PASSWORD = '8055'; // used when DASHBOARD_PASSWORD is not set in .env

export const config = {
  port,
  host,
  publicUrl: process.env.PUBLIC_URL || `http://localhost:${port}`,
  user: process.env.DASHBOARD_USER || 'admin',
  password: process.env.DASHBOARD_PASSWORD || DEFAULT_PASSWORD,
  passwordIsDefault: !process.env.DASHBOARD_PASSWORD,
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  hookToken: process.env.HOOK_TOKEN || '',
  notifyWebhook: process.env.NOTIFY_WEBHOOK_URL || '',
  brokerAgent: process.env.BROKER_AGENT || '',
  uploadsDir: path.join(ROOT, 'data', 'uploads'),
  runsDir: process.env.RUNS_DIR || path.join(ROOT, 'runs'),
  // Guard rails so agents can't loop forever or burn unlimited tokens.
  maxSubtasks: 8,
  maxInfoRequests: 2, // how many times one worker may ask the broker for info per attempt
  maxRetries: 1, // how many times the broker sends rejected work back
};
