export type Ok<T> = { readonly ok: true; readonly value: T };
export type Err<E> = { readonly ok: false; readonly error: E };

/** An expected outcome as a value: `E` is a union told apart by a literal `kind`. */
export type Result<T, E> = Ok<T> | Err<E>;

export const ok = <T>(value: T): Ok<T> => ({ ok: true, value });
export const err = <const E>(error: E): Err<E> => ({ ok: false, error });

export const map = <T, E, U>(
  result: Result<T, E>,
  change: (value: T) => U,
): Result<U, E> => (result.ok ? ok(change(result.value)) : result);

export const andThen = <T, E, U, F>(
  result: Result<T, E>,
  next: (value: T) => Result<U, F>,
): Result<U, E | F> => (result.ok ? next(result.value) : result);

/** `andThen` for a next step that takes time. */
export const andThenAsync = <T, E, U, F>(
  result: Result<T, E>,
  next: (value: T) => Promise<Result<U, F>>,
): Promise<Result<U, E | F>> =>
  result.ok ? next(result.value) : Promise.resolve(result);

/** Ends a Result: what a success becomes, and what a failure becomes. */
export const match = <T, E, A, B>(
  result: Result<T, E>,
  on: {
    readonly ok: (value: T) => A;
    readonly err: (error: E) => B;
  },
): A | B => (result.ok ? on.ok(result.value) : on.err(result.error));

export const fromNullable = <T, const E>(
  value: T | undefined,
  error: E,
): Result<T, E> => (value === undefined ? err(error) : ok(value));

/** Every value, or the first failure. */
export const all = <T, E>(
  results: readonly Result<T, E>[],
): Result<readonly T[], E> =>
  results.find((result): result is Err<E> => !result.ok) ??
  ok(results.flatMap((result) => (result.ok ? [result.value] : [])));

/** The first broken rule, as a failure. Each row is `[broken, error]`. */
export const firstBroken = <E>(
  rules: readonly (readonly [boolean, E])[],
): Result<undefined, E> => {
  const broken = rules.find(([isBroken]) => isBroken);
  return broken === undefined ? ok(undefined) : err(broken[1]);
};

/**
 * Do-notation. Inside `gen`, `yield* unwrap(result)` gives the value of a
 * success and ends the block with the failure otherwise, so a run of steps
 * reads top to bottom and its error type is the union of theirs.
 */
export function* unwrap<T, E>(result: Result<T, E>): Generator<Err<E>, T> {
  if (result.ok) return result.value;
  yield result;
  throw new Error("A failed Result was resumed");
}

export const gen = <Y extends Err<unknown>, T>(
  steps: () => Generator<Y, T>,
): Result<T, Y["error"]> => {
  const step = steps().next();
  return step.done ? ok(step.value) : err(step.value.error);
};

export const genAsync = async <Y extends Err<unknown>, T>(
  steps: () => AsyncGenerator<Y, T>,
): Promise<Result<T, Y["error"]>> => {
  const step = await steps().next();
  return step.done ? ok(step.value) : err(step.value.error);
};

/**
 * Runs `work` in one transaction: commits when it returns a success, rolls
 * back when it returns a failure or throws.
 */
export type UnitOfWork = <T, E>(work: () => Result<T, E>) => Result<T, E>;
