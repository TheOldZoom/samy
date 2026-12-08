const pending = new Map<string, Promise<void>>();

export async function withModerationLock<T>(
  guildId: string,
  userId: string,
  type: string,
  work: () => Promise<T>,
): Promise<T> {
  const key = `${guildId}:${userId}:${type}`;
  const previous = pending.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  pending.set(key, current);

  await previous;
  try {
    return await work();
  } finally {
    if (pending.get(key) === current) pending.delete(key);
    release();
  }
}
