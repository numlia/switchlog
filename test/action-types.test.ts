import type { Action } from '../time-tracking/domain/tracking.ts';

const edit = { kind: 'edit', content: '修正した作業', link: false } as const;

/** @see ../docs/testing/perspectives/time-tracking/domain/tracking-test.md */
// Case: TC-009
({ ...edit, id: 'record-1' }) satisfies Action;

// Case: TC-010
// @ts-expect-error 履歴編集には対象の区間IDが必要。
edit satisfies Action;
