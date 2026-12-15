export async function runConcurrent<T>(
  items: readonly T[],
  concurrency: number,
  run: (item: T, index: number) => Promise<void>,
) {
  if (!Number.isInteger(concurrency) || concurrency < 1)
    throw new RangeError("Concurrency must be a positive integer");

  let nextIndex = 0;
  let stopped = false;
  let failure: unknown;

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (!stopped) {
        const index = nextIndex++;
        if (index >= items.length) return;
        try {
          await run(items[index]!, index);
        } catch (error) {
          failure ??= error;
          stopped = true;
        }
      }
    }),
  );

  if (failure !== undefined) throw failure;
}
