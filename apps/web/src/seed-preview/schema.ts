import { z } from 'zod';

/**
 * Shape of the development-only seed preview written by scripts/seed.ts.
 *
 * This is not a production API. It exists so M1 seed data can be seen in the
 * Vite dev server without auth or a setup flow.
 */
export const seedPreviewSchema = z.strictObject({
  generatedAt: z.iso.datetime(),
  channels: z.array(
    z.strictObject({
      name: z.string().min(1),
      topic: z.string().nullable(),
      position: z.number().int().nonnegative(),
    }),
  ),
  members: z.array(
    z.strictObject({
      username: z.string().min(1),
      role: z.enum(['admin', 'member']),
    }),
  ),
});

export type SeedPreviewData = z.infer<typeof seedPreviewSchema>;
