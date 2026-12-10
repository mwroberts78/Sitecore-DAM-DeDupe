import 'dotenv/config';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({
  allowPositionals: true,
  options: {
    'report-only': { type: 'boolean', default: false },
    'retry-failed': { type: 'boolean', default: false },
    'refresh-metadata': { type: 'boolean', default: false },
    fresh: { type: 'boolean', default: false },
    threshold: { type: 'string' },
    group: { type: 'string', multiple: true },
    limit: { type: 'string' },
    all: { type: 'boolean', default: false },
  },
});

const env = process.env;
const reportOnly = args['report-only'];
const missing: string[] = [];

// Reads required variable;
function required(name: string): string {
  const value = env[name];
  if (!value && !reportOnly) missing.push(name);
  return value ?? '';
}

const baseUrl = required('CH_BASE_URL').replace(/\/+$/, '');
const clientId = required('CH_CLIENT_ID');
const clientSecret = required('CH_CLIENT_SECRET');

if (missing.length) {
  throw new Error(
    `Missing required environment variables: ${missing.join(', ')}`,
  );
}

export const config = {
  args,
  baseUrl,
  clientId,
  clientSecret,
  // Max differing bits (out of 128) for two images to count as near-duplicates
  threshold: Number(args.threshold ?? env.MATCH_THRESHOLD ?? 10),
  concurrency: Number(env.CONCURRENCY ?? 4),
  requestsPerSecond: Number(env.REQUESTS_PER_SECOND ?? 8),
  pageSize: 100,
  dataDir: 'data',
  reportDir: 'report',
};

export type Config = typeof config;
