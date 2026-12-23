// @vitest-environment node
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { noStoreOn5xx } from "./noStoreOn5xx";

const COMMITTED = "public, s-maxage=3600, stale-while-revalidate=86400";

/** One real response, with the cache header committed before the status is known -- proxy.ts's
 * order. The patch goes on a subclass so it cannot leak into other tests. */
async function cacheControl(status: number, finish: (res: ServerResponse) => void) {
  class Patched extends ServerResponse<IncomingMessage> {}
  noStoreOn5xx(Patched.prototype);
  const server = createServer({ ServerResponse: Patched }, (_req, res) => {
    res.setHeader("Cache-Control", COMMITTED);
    res.statusCode = status;
    finish(res);
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/`, { redirect: "manual" });
    expect(res.status).toBe(status);
    return res.headers.get("cache-control");
  } finally {
    server.close();
  }
}

it.each([500, 503])("replaces a committed public cache header on a %i", async (status) => {
  // Both ways a response starts: an explicit writeHead, and Node's implicit one on end().
  expect(await cacheControl(status, (res) => res.end("x"))).toBe("no-store");
  expect(await cacheControl(status, (res) => res.writeHead(status).end("x"))).toBe("no-store");
});

it.each([200, 308, 404, 499])("leaves the committed header alone on a %i", async (status) => {
  expect(await cacheControl(status, (res) => res.end("x"))).toBe(COMMITTED);
});
