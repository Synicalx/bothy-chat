import { seedPreviewSchema, type SeedPreviewData } from './schema';

export const SEED_PREVIEW_PATH = '/seed-preview.json';

/**
 * Fetch and validate the development-only seed preview.
 *
 * Any failure (absent file, non-2xx response, malformed JSON, or schema
 * mismatch) returns null. The caller renders nothing, so a missing preview can
 * never break the M1 status card or the production UI.
 */
export async function fetchSeedPreview(
  signal?: AbortSignal,
): Promise<SeedPreviewData | null> {
  try {
    const response = await fetch(SEED_PREVIEW_PATH, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
    });

    if (!response.ok) {
      return null;
    }

    const payload: unknown = await response.json();
    const parsed = seedPreviewSchema.safeParse(payload);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
