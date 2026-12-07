import { resolve } from 'node:path';

export type AppConfig = ReturnType<typeof settings>;

export function settings(env: Record<string, string | undefined> = process.env) {
  const port = Number(env.PORT || 8787);
  const origin = (env.WEB_ORIGIN || `http://localhost:${port}`).replace(/\/$/, '');
  const production = env.NODE_ENV === 'production';
  if (production && !origin.startsWith('https://'))
    throw new Error('Set an HTTPS WEB_ORIGIN in production.');
  const months = Number(env.HOSTING_MONTHS || 6);
  const photoLimit = Number(env.PHOTO_LIMIT || 3000);
  if (!Number.isInteger(months) || months < 6 || months > 12)
    throw new Error('HOSTING_MONTHS must be between 6 and 12.');
  if (!Number.isInteger(photoLimit) || photoLimit < 3000 || photoLimit > 5000)
    throw new Error('PHOTO_LIMIT must be between 3000 and 5000.');
  return {
    port,
    origin,
    production,
    months,
    photoLimit,
    dir: resolve(env.DATA_DIR || 'data'),
    secureCookies: origin.startsWith('https://'),
    trustProxy: env.TRUST_PROXY === 'true',
    testCheckout: !production && env.ENABLE_TEST_CHECKOUT === 'true',
    metricsKey: env.METRICS_KEY || '',
    driveClientId: env.GOOGLE_DRIVE_CLIENT_ID || null,
    driveApiKey: env.GOOGLE_DRIVE_BROWSER_KEY || null,
    stripeKey: env.STRIPE_SECRET_KEY || '',
    razorKey: env.RAZORPAY_KEY_ID || '',
    razorSecret: env.RAZORPAY_KEY_SECRET || '',
    revenueCatKey: env.REVENUECAT_SECRET_KEY || '',
    revenueProducts: (env.REVENUECAT_PRODUCT_IDS || 'wedding_album')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
  };
}

export function expiration(months: number) {
  const date = new Date();
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString();
}
