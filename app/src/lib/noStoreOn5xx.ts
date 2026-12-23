import type { ServerResponse } from "node:http";

/** Send every 5xx as `Cache-Control: no-store`, whatever was set on it before.
 *
 * `proxy.ts` chooses the header before the page runs, so a page that then throws would ship its
 * 500 under a public `s-maxage`. `writeHead` is the one place that knows the final status while
 * headers are still writable: Node calls it for every response, including one ended with only
 * `statusCode` set. See docs/architecture/hosting.md § "A 5xx is never cached". */
export function noStoreOn5xx(proto: ServerResponse): void {
  const writeHead = proto.writeHead;
  proto.writeHead = function (this: ServerResponse, ...args: unknown[]) {
    if ((args[0] as number) >= 500) this.setHeader("Cache-Control", "no-store");
    return Reflect.apply(writeHead, this, args);
  } as typeof writeHead;
}
