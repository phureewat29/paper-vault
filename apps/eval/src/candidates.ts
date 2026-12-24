export type Size = "small" | "medium" | "large";

/**
 * The models a run plays unless `--model` names others: small to large in
 * each family, as OpenRouter listed them in December 2026, each with tool
 * calling.
 */
export const CANDIDATES: readonly {
  readonly model: string;
  readonly size: Size;
}[] = [
  { model: "qwen/qwen4-35b-a3b", size: "small" },
  { model: "qwen/qwen4-max", size: "large" },
  { model: "google/gemma-4-31b-it", size: "small" },
  { model: "google/gemini-4-hydrogen", size: "small" },
  { model: "google/gemini-4-carbon", size: "large" },
  { model: "openai/gpt-6-luna", size: "small" },
  { model: "openai/gpt-6.2-sol", size: "medium" },
  { model: "openai/gpt-6.3-astra", size: "large" },
  { model: "anthropic/claude-haiku-5.5", size: "small" },
  { model: "anthropic/claude-sonnet-5.6", size: "medium" },
  { model: "anthropic/claude-opus-5.6", size: "large" },
  { model: "deepseek/deepseek-v4.1-flash-1214", size: "small" },
  { model: "deepseek/deepseek-v4-pro-0813", size: "large" },
];

export const sizeOf = (model: string): Size | undefined =>
  CANDIDATES.find((candidate) => candidate.model === model)?.size;
