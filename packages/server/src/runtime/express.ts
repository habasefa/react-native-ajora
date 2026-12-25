import type {
  NextFunction,
  Request as ExpressRequest,
  Response as ExpressResponse,
} from "express";
import {
  createFetchRequestFromExpress,
  sendFetchResponse,
} from "./express-bridge";
import type { AjoraHandler } from "./handler";

/**
 * Express middleware for a handler. Mount it without a path, or give the
 * handler the full path as its `basePath`:
 *
 *   app.use('/api/ajora', toExpress(createAjoraHandler(runtime, { basePath: '/api/ajora' })))
 *
 * It sends no CORS headers: apps do not need them. For a web page on another
 * origin, put your own `cors()` with a list of origins in front.
 */
export function toExpress(handler: AjoraHandler) {
  return (req: ExpressRequest, res: ExpressResponse, next: NextFunction) => {
    handler(createFetchRequestFromExpress(req))
      .then((response) => sendFetchResponse(res, response))
      .catch(next);
  };
}
