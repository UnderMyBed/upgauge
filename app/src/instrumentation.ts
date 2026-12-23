/** Next calls this once per server process, before the first request. */
export async function register() {
  // The positive form, so the bundler drops `node:http` from the edge build.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { ServerResponse } = await import("node:http");
    const { noStoreOn5xx } = await import("@/lib/noStoreOn5xx");
    noStoreOn5xx(ServerResponse.prototype);
  }
}
