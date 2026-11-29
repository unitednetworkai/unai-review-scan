export declare const DEFAULT_ENDPOINT: string;
export declare const DEFAULT_PATHS: readonly string[];

export interface ScanOptions {
  /** The site's Umami website ID. */
  websiteId: string;
  /** Production hostnames only (apex + www). Previews, workers.dev and localhost are never counted. */
  hosts: readonly string[];
  /** Defaults to /review, /resena, /reseña. */
  paths?: readonly string[];
  endpoint?: string;
  title?: string;
  /** Visitor IP when the platform passes it outside the headers (Netlify `context.ip`). */
  ip?: string;
  fetch?: typeof fetch;
}

export declare function isReviewPath(pathname: string, paths?: readonly string[]): boolean;
export declare function clientIp(headers: Headers): string;
export declare function skipReason(request: Request, opts: { hosts: readonly string[] }): string | null;
export declare function buildPayload(
  request: Request,
  opts: { websiteId: string; title?: string; ip?: string },
): { type: 'event'; payload: Record<string, string> };
export declare function reviewScan(
  request: Request,
  opts: ScanOptions,
): Promise<{ ok: boolean; status?: number }> | null;
export declare function isGoogleReviewRedirect(response: Response): boolean;
export declare function countReviewRedirect(
  request: Request,
  response: Response,
  waitUntil: ((p: Promise<unknown>) => void) | undefined,
  opts: ScanOptions,
): Response;
export declare function trackReviewScan(
  request: Request,
  waitUntil: ((p: Promise<unknown>) => void) | undefined,
  opts: ScanOptions,
): boolean;
