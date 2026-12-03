import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { API_PREFIX } from '../../api-prefix.js';
import type { StorageConfig } from '../../config/app-config.js';

/**
 * Optional hosting of the built web app by the API itself (POC only, ADR-013): used when no
 * CDN sits in front, so the PWA and the API share one HTTPS origin (API Gateway). Off unless
 * WEB_DIST_DIR is set. It also sets the SEC-09 headers a CDN would otherwise add.
 */

/** Host of the photo bucket that presigned URLs point at (virtual-hosted style). */
export const photoOrigin = (storage: StorageConfig): string | undefined =>
  storage.region && !storage.forcePathStyle
    ? `https://${storage.photoBucket}.s3.${storage.region}.amazonaws.com`
    : undefined;

/** SEC-09: same-origin only, plus the photo bucket for presigned PUT/GET. No inline code. */
export const contentSecurityPolicy = (photos: string | undefined): string => {
  const extra = photos ? ` ${photos}` : '';
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    `img-src 'self' data: blob:${extra}`,
    `connect-src 'self'${extra}`,
    "worker-src 'self' blob:",
    "media-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
};

export const securityHeaders = (csp: string) => {
  const headers: Record<string, string> = {
    'Content-Security-Policy': csp,
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
  };
  return (_req: Request, res: Response, next: NextFunction): void => {
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    next();
  };
};

const API_PATH = `/${API_PREFIX}`;

/** True for app routes such as `/`, `/lot/SB-1`: GET, not the API, no file extension. */
export const isAppRoute = (method: string, path: string): boolean =>
  (method === 'GET' || method === 'HEAD') &&
  path !== API_PATH &&
  !path.startsWith(`${API_PATH}/`) &&
  !path.split('/').pop()?.includes('.');

/** Client-side routing: app routes get index.html, never cached (new builds load at once). */
export const spaFallback = (indexFile: string) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!isAppRoute(req.method, req.path)) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexFile);
  };
};

/** Hashed build files are immutable; everything else is revalidated on every load. */
export const cacheControlFor = (filePath: string): string =>
  /[\\/]assets[\\/]/.test(filePath) ? 'public, max-age=31536000, immutable' : 'no-cache';

export const hostWebApp = (
  app: NestExpressApplication,
  webDistDir: string,
  storage: StorageConfig,
): void => {
  app.use(securityHeaders(contentSecurityPolicy(photoOrigin(storage))));
  app.useStaticAssets(webDistDir, {
    index: false,
    setHeaders: (res: Response, filePath: string) => {
      res.setHeader('Cache-Control', cacheControlFor(filePath));
    },
  });
  app.use(spaFallback(join(webDistDir, 'index.html')));
};
