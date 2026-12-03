/**
 * Local development only (ADR-011 q5): AWS Emulator does not answer CORS preflights, so the
 * browser sends presigned S3 requests to the Vite dev server (/__s3, same origin), which
 * forwards them unchanged to the emulator. Path and query (with the signature) are kept
 * byte-for-byte, and the proxy restores the signed Host, so the signature still verifies.
 * Production builds never rewrite: the URL goes straight to S3.
 */
export const DEV_S3_PREFIX = '/__s3';

export const rewriteForDevProxy = (url: string, devOrigin: string): string => {
  if (!devOrigin) return url;
  const u = new URL(url);
  if (u.origin !== new URL(devOrigin).origin) return url;
  return `${DEV_S3_PREFIX}${u.pathname}${u.search}`;
};

export const s3Url = (url: string): string =>
  import.meta.env.DEV ? rewriteForDevProxy(url, __DEV_S3_ORIGIN__) : url;
