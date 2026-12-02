/** Vite preloads are an array of stylesheet promises and skipped (void) links. */
export function settlePreloads(
  requests: readonly (PromiseLike<void> | void)[],
) {
  return Promise.all(
    requests.map((request) =>
      Promise.resolve(request).then(
        (value) => ({ status: "fulfilled" as const, value }),
        (reason: unknown) => ({ status: "rejected" as const, reason }),
      ),
    ),
  );
}
