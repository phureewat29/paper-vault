import type { ServerType } from "@hono/node-server";
import type { MiddlewareHandler } from "hono";
import { serve as listen } from "@hono/node-server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import type { Ports } from "@paper-vault/api";
import { appRouter, refusalOf } from "@paper-vault/api";

/** A deposit of 25 MB is 34 MB as base64, plus its envelope. */
const MAX_BODY_BYTES = 40 * 1024 * 1024;

const isLoopback = (host: string): boolean =>
  host === "localhost" || host === "::1" || host.startsWith("127.");

const urlOf = (host: string, port: number): string =>
  `http://${host.includes(":") ? `[${host}]` : host}:${port}`;

/**
 * Refuses a body over `maxBytes`. Hono checks a declared length before it
 * reads anything, and once it has opened the body Node no longer drops what
 * is left: a client that sent all of it would reuse a socket whose next
 * request is never read. So the refusal first reads the body to its end.
 */
export const drainingBodyLimit = (
  maxBytes: number,
  refusal: () => Response,
): MiddlewareHandler =>
  bodyLimit({
    maxSize: maxBytes,
    onError: async (context) => {
      await context.req.raw.body
        ?.pipeTo(new WritableStream())
        .catch(() => undefined);
      return refusal();
    },
  });

/** Tailscale Funnel marks each request it brings in from the internet with this header. */
const FUNNEL = "Tailscale-Funnel-Request";

/**
 * The signed API: every path is a procedure of the one router. A request
 * that came in through Tailscale Funnel is refused before it is read: the
 * vault serves only the tailnet, never the internet (F17).
 */
const apiOf = (ports: Ports): Hono =>
  new Hono()
    .use(async (context, next) =>
      context.req.header(FUNNEL) === undefined
        ? next()
        : refusalOf({
            kind: "funnel_refused",
            message:
              "The vault does not serve the internet. Stop Tailscale Funnel on this port and use tailscale serve.",
          }),
    )
    .use(
      drainingBodyLimit(MAX_BODY_BYTES, () => refusalOf({ kind: "too_large" })),
    )
    .all("*", (context) =>
      fetchRequestHandler({
        endpoint: "",
        req: context.req.raw,
        router: appRouter,
        createContext: ({ req }) => ({ headers: req.headers, ports }),
      }),
    );

/**
 * Serves the signed API. Requests travel in the clear, and a signed
 * request proves who sent it but hides nothing, so a host other than
 * loopback gets a warning: put TLS in front of it.
 */
export const serve = (
  ports: Ports,
  address: { readonly host: string; readonly port: number },
): Promise<{ readonly server: ServerType; readonly url: string }> => {
  const { host, port } = address;
  if (!isLoopback(host))
    process.stderr.write(
      `${JSON.stringify({
        warning: "not_loopback",
        host,
        message:
          "The vault is reachable from other machines and does not encrypt traffic. Put TLS in front of it.",
      })}\n`,
    );

  return new Promise((resolve, reject) => {
    const server = listen(
      {
        fetch: apiOf(ports).fetch,
        hostname: host,
        port,
        // A refused body is read to its end by drainingBodyLimit; Hono would also close the socket half a second after any answer, which a client still sending meets as a reset.
        autoCleanupIncoming: false,
      },
      (bound) => {
        resolve({ server, url: urlOf(host, bound.port) });
      },
    );
    server.once("error", reject);
  });
};
