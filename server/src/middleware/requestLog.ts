import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { logger } from '../logger';

/**
 * One line per request, on the way out.
 *
 * Until this existed the server logged exactly one line in its whole life — the
 * one saying it had started. A production pairing failure was diagnosed by
 * decrypting a tenant key and querying the database by hand, because nothing
 * here said whether a request had even arrived. That is the gap this closes.
 *
 * What it deliberately does NOT record: query strings, request bodies and
 * headers. Pairing handles, device signatures and bearer tokens live in those,
 * and a log line is the easiest place in a system to leak a credential from.
 * The path is recorded with its ids intact, which is what makes a trace
 * findable, and nothing else travels with it.
 */
export function requestLog(req: Request, res: Response, next: NextFunction): void {
  const started = process.hrtime.bigint();
  // Snapshot the path NOW. Express rewrites `req.url` (and therefore `req.path`)
  // while a mounted router handles the request, so reading it when the response
  // finishes reports the wrong thing — or nothing. `originalUrl` is never
  // rewritten; the query string is cut off it here and never recorded.
  const path = req.originalUrl.split('?')[0];
  // Honour an upstream id so the calling service's trace and this one line up.
  const requestId = (req.header('x-request-id') || randomUUID()).slice(0, 64);
  res.setHeader('x-request-id', requestId);
  (req as Request & { requestId?: string }).requestId = requestId;

  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const context = {
      requestId,
      method: req.method,
      path,
      status: res.statusCode,
      ms: Math.round(ms),
      // Set by integratorAuth when the caller authenticated; absent otherwise,
      // which is itself worth seeing on a 401.
      tenantId: (req as Request & { tenant?: { id?: string } }).tenant?.id,
    };

    // A 5xx is ours. A 4xx is usually the caller's, but 401/403/404 on this
    // server are exactly the ones worth noticing, so they are warnings.
    if (res.statusCode >= 500) logger.error('request failed', context);
    else if (res.statusCode >= 400) logger.warn('request refused', context);
    else logger.info('request', context);
  });

  next();
}
