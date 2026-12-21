import type { ServerType } from "@hono/node-server";
import type { MiddlewareHandler } from "hono";
import { serve as serveHono } from "@hono/node-server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Hono } from "hono";

import type { Ports } from "@paper-vault/api";
import { appRouter, refusalOf } from "@paper-vault/api";

/** A deposit of 25 MB is 34 MB as base64, plus its envelope. */
const MAX_BODY_BYTES = 40 * 1024 * 1024;

const isLoopback = (host: string): boolean =>
  host === "localhost" || host === "::1" || host.startsWith("127.");

const urlOf = (host: string, port: number): string =>
  `http://${host.includes(":") ? `[${host}]` : host}:${port}`;

type Read = { readonly chunks: readonly Uint8Array[]; readonly bytes: number };

/** Reads a body to its end, keeping its chunks only while they total at most `maxBytes`. */
const readTo = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  maxBytes: number,
  read: Read = { chunks: [], bytes: 0 },
): Promise<Read> => {
  const { done, value } = await reader.read();
  const bytes = read.bytes + (value?.length ?? 0);
  return done
    ? read
    : readTo(reader, maxBytes, {
        chunks: bytes > maxBytes ? [] : [...read.chunks, value],
        bytes,
      });
};

/**
 * Refuses a body over `maxBytes`, after reading it to its end. Refused
 * unread, the rest would stay on the socket: a client that had sent all of
 * it, as on Windows, would reuse that socket for a request nobody reads.
 */
export const bodyLimit =
  (maxBytes: number, refusal: () => Response): MiddlewareHandler =>
  async (context, next) => {
    const { raw } = context.req;
    const read =
      raw.body === null
        ? undefined
        : await readTo(raw.body.getReader(), maxBytes);
    context.req.raw =
      read === undefined
        ? raw
        : new Request(raw, { body: Buffer.concat(read.chunks) });
    return (read?.bytes ?? 0) > maxBytes ? refusal() : next();
  };

/**
 * Serves `fetch` at `address`. Each body is read to its end by bodyLimit,
 * so Hono must not also close a socket half a second after its answer,
 * which a client still sending meets as a reset.
 */
export const listen = (
  fetch: Parameters<typeof serveHono>[0]["fetch"],
  address: { readonly hostname: string; readonly port: number },
  listening: (port: number) => void,
): ServerType =>
  serveHono({ fetch, ...address, autoCleanupIncoming: false }, ({ port }) => {
    listening(port);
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
    .use(bodyLimit(MAX_BODY_BYTES, () => refusalOf({ kind: "too_large" })))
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
      apiOf(ports).fetch,
      { hostname: host, port },
      (boundPort) => {
        resolve({ server, url: urlOf(host, boundPort) });
      },
    );
    server.once("error", reject);
  });
};
