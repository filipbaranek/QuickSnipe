/** Rust/`std::expected`-style result for expected failures (wrong password, invalid data, …).
 *  Exceptions are kept for bugs and for driver errors that abort a step. */
export type Result<T, E = string> = { ok: true; value: T } | { ok: false; error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });
