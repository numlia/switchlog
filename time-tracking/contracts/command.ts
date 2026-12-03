import { z } from 'zod';
import { validIdentifier } from '../domain/tracking.ts';

export const identifier = z.string().refine(validIdentifier);
const time = z.int();

// 旧形式の保存値は構造を検査し、新規HTTP要求にだけ現在の文字数・行数制限を適用する。
export function commandSchema(opId: z.ZodString, content: z.ZodString, lines: z.ZodArray<z.ZodString>) {
  const action = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal(['start', 'switch']), content }),
    z.strictObject({ kind: z.literal(['interrupt', 'return', 'stop']) }),
    z.strictObject({ kind: z.literal('presets'), lines }),
    z.strictObject({ kind: z.literal('edit'), id: identifier, content, start: time.optional(),
      end: time.optional(), link: z.boolean() }),
    z.strictObject({ kind: z.literal('add'), content, start: time, end: time }),
    z.strictObject({ kind: z.literal('deleteRecord'), id: identifier }),
    z.strictObject({ kind: z.literal('forgetSuggestion'), source: z.enum(['recent', 'tags']), value: z.string() }),
  ]);
  return z.strictObject({ opId, baseVersion: z.int().nonnegative(), action });
}
