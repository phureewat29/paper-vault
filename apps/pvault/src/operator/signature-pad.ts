import type { HttpBindings } from "@hono/node-server";
import { randomBytes } from "node:crypto";
import { serve } from "@hono/node-server";
import { attempt } from "es-toolkit";
import { Hono } from "hono";
import { z } from "zod";

import type { Path } from "@paper-vault/core/custody";
import type { Result } from "@paper-vault/core/result";
import { err, match, ok } from "@paper-vault/core/result";
import { drainingBodyLimit } from "@paper-vault/vault";

const PAD_OPEN_MS = 5 * 60 * 1000;
const MAX_DRAWING_BYTES = 2 * 1024 * 1024;

const Drawn = z.strictObject({
  paths: z.array(z.array(z.tuple([z.number(), z.number()]))),
});

const PAGE = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Signature pad</title>
<style>
  body { font: 16px system-ui, sans-serif; margin: 2rem auto; max-width: 720px; padding: 0 1rem; }
  canvas { width: 100%; height: 280px; border: 1px solid #888; border-radius: 6px; touch-action: none; }
  button { font: inherit; padding: .5rem 1.25rem; margin: 1rem .5rem 0 0; }
</style>
<p>Sign in the box, then save. The page works once.</p>
<canvas id="pad"></canvas>
<div><button id="save">Save</button><button id="clear">Clear</button> <span id="said"></span></div>
<script>
  const pad = document.getElementById("pad");
  const said = document.getElementById("said");
  const ink = pad.getContext("2d");
  const paths = [];
  const size = () => { pad.width = pad.clientWidth; pad.height = pad.clientHeight; ink.lineWidth = 2; ink.lineCap = "round"; ink.lineJoin = "round"; ink.strokeStyle = "#16288c"; };
  const point = (event) => [event.offsetX, event.offsetY];
  size();
  pad.addEventListener("pointerdown", (event) => { pad.setPointerCapture(event.pointerId); paths.push([point(event)]); });
  pad.addEventListener("pointermove", (event) => {
    if (event.buttons === 0 || paths.length === 0) return;
    const path = paths[paths.length - 1];
    const from = path[path.length - 1];
    const to = point(event);
    path.push(to);
    ink.beginPath(); ink.moveTo(from[0], from[1]); ink.lineTo(to[0], to[1]); ink.stroke();
  });
  document.getElementById("clear").addEventListener("click", () => { paths.length = 0; size(); });
  document.getElementById("save").addEventListener("click", async () => {
    const response = await fetch(location.pathname, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paths }) });
    said.textContent = response.ok ? "Saved. You can close this page." : "Not saved: draw a signature first.";
    if (response.ok) document.querySelectorAll("button").forEach((button) => { button.disabled = true; });
  });
</script>
`;

const drawnIn = (
  body: string,
): Result<readonly Path[], { readonly kind: "nothing_drawn" }> => {
  const [, value] = attempt((): unknown => JSON.parse(body));
  const drawn = Drawn.safeParse(value);
  const inked =
    drawn.success && drawn.data.paths.some((path) => path.length > 0);
  return inked ? ok(drawn.data.paths) : err({ kind: "nothing_drawn" });
};

/**
 * Serves one page on loopback under a path nobody can guess, takes the
 * first drawing posted to it, and closes. `announce` gets the address to
 * open.
 */
export const drawOnPad = (
  announce: (url: string) => void,
): Promise<Result<readonly Path[], { readonly kind: "pad_timed_out" }>> =>
  new Promise((resolve) => {
    const path = `/${randomBytes(16).toString("hex")}`;
    const finish = (
      result: Result<readonly Path[], { readonly kind: "pad_timed_out" }>,
    ) => {
      clearTimeout(timer);
      server.close();
      resolve(result);
    };

    const pad = new Hono<{ Bindings: HttpBindings }>()
      .get(path, (context) => context.html(PAGE))
      .post(
        path,
        drainingBodyLimit(
          MAX_DRAWING_BYTES,
          () => new Response(null, { status: 413 }),
        ),
        async (context) =>
          match(drawnIn(await context.req.text()), {
            ok: (paths) => {
              context.env.outgoing.once("finish", () => {
                finish(ok(paths));
              });
              return context.body(null, 204, { connection: "close" });
            },
            err: () => context.body(null, 422),
          }),
      );
    const server = serve(
      {
        fetch: pad.fetch,
        hostname: "127.0.0.1",
        port: 0,
        // drainingBodyLimit reads a refused body; Hono would also close the socket half a second after any answer.
        autoCleanupIncoming: false,
      },
      (bound) => {
        announce(`http://127.0.0.1:${bound.port}${path}`);
      },
    );
    const timer = setTimeout(() => {
      finish(err({ kind: "pad_timed_out" }));
    }, PAD_OPEN_MS);
  });
