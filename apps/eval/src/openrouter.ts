import { attemptAsync, delay } from "es-toolkit";
import { z } from "zod";

import type { Result } from "@paper-vault/core/result";
import { err, match, ok } from "@paper-vault/core/result";

import type { Completion as CompletionType, ProviderFailure } from "./model.ts";
import type { CompletionRequest } from "./usecases.ts";
import { Completion } from "./model.ts";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const TIMEOUT_MS = 180_000;
const RETRIES = 2;
const RETRY_AFTER_MS = 3_000;
const TIMED_OUT = 504;
const TRANSIENT: ReadonlySet<number> = new Set([429, 500, 502, 503, TIMED_OUT]);

const ProviderError = z.object({
  code: z.number().optional().catch(undefined),
  message: z.string(),
});

/** OpenRouter answers 200 before the model starts, so an error after that comes in the body, on its own or on the choice it cut short. */
const Refused = z.union([
  z.object({ error: ProviderError }).transform(({ error }) => error),
  z
    .object({ choices: z.tuple([z.object({ error: ProviderError })]) })
    .transform(({ choices: [{ error }] }) => error),
]);

const reasonOf = (problem: unknown) =>
  problem instanceof Error ? problem.message : undefined;

/** The timeout is this side's own, so the 200 that came before it says nothing. */
const timedOut = (problem: unknown) =>
  problem instanceof Error && problem.name === "TimeoutError"
    ? TIMED_OUT
    : undefined;

const failure = (status: number, message: string): ProviderFailure => ({
  kind: "provider_error",
  status,
  message,
});

const once = async (
  apiKey: string,
  { model, messages, tools }: CompletionRequest,
): Promise<Result<CompletionType, ProviderFailure>> => {
  const [fetchError, response] = await attemptAsync(() =>
    fetch(ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ model, messages, tools, tool_choice: "auto" }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }),
  );
  // OpenRouter answers 200 at once and holds the body until the model ends, so a slow model times out here.
  const [bodyError, body] = await attemptAsync(async (): Promise<unknown> =>
    response?.json(),
  );
  const completion = Completion.safeParse(body);
  const refused = Refused.safeParse(body).data;
  return response?.ok === true && completion.success && refused === undefined
    ? ok(completion.data)
    : err(
        failure(
          refused?.code ??
            timedOut(fetchError ?? bodyError) ??
            response?.status ??
            0,
          refused?.message ??
            reasonOf(fetchError) ??
            reasonOf(bodyError) ??
            "The answer was not a completion.",
        ),
      );
};

/** Retries a rate limit, a server error or a timeout, which say nothing about the model. */
export const completeWith =
  (apiKey: string) =>
  async (
    request: CompletionRequest,
    retriesLeft = RETRIES,
  ): Promise<Result<CompletionType, ProviderFailure>> => {
    const result = await once(apiKey, request);
    const transient =
      retriesLeft > 0 &&
      match(result, {
        ok: () => false,
        err: ({ status }) => TRANSIENT.has(status),
      });
    return transient
      ? delay(RETRY_AFTER_MS).then(() =>
          completeWith(apiKey)(request, retriesLeft - 1),
        )
      : result;
  };
