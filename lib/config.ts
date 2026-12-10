import 'dotenv/config';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({
  options: {
    'report-only': { type: 'boolean', default: false },
    'retry-failed': { type: 'boolean', default: false },
    fresh: { type: 'boolean', default: false },
    threshold: { type: 'string' },
  },
});

const env = process.env;

if (!args['report-only']) {
  const missing = ['CH_BASE_URL', 'CH_CLIENT_ID', 'CH_CLIENT_SECRET'].filter(
    (key) => !env[key],
  );

  if (missing.length) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}`,
    );
  }
}

export const config = {
  args,
  baseUrl: (env.CH_BASE_URL ?? '').replace(/\/+$/, ''),
  clientId: env.CH_CLIENT_ID ?? '',
  clientSecret: env.CLIENT_SECRET ?? '',
  // Max differing bits (out of 128) for two images to count as near-duplicates
  threshold: Number(args.threshold ?? env.MATCH_THRESHOLD ?? 10),
  concurrency: Number(env.CONCURRENCY ?? 4),
  requestsPerSecond: Number(env.REQUESTS_PER_SECOND ?? 8),
  pageSize: 100,
  dataDir: 'data',
  reportDir: 'report',
};

export type Config = typeof config;
