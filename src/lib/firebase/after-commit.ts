/**
 * After a successful operational write, optional refresh must not rewrite success as failure.
 */
export async function resolveAfterCommit<T>(
  committed: T,
  refresh: () => Promise<T | null>,
): Promise<{ value: T; refreshError?: string }> {
  try {
    const fresh = await refresh();
    if (fresh) return { value: fresh };
    return {
      value: committed,
      refreshError: 'Could not re-read the committed record.',
    };
  } catch (error) {
    return {
      value: committed,
      refreshError: error instanceof Error ? error.message : 'Could not re-read the committed record.',
    };
  }
}
