/**
 * Scores one AI match (audit_category_match) answer. A bug contract counts as
 * matched when any checklist category that covers its known bug was picked;
 * fixed and clean contracts are only measured for how many categories they get.
 * Pure, so it can be unit-tested and re-run over recorded results.
 */

export interface MatchScore {
  /** a category covering the known bug was picked (null for fixed and clean contracts) */
  hit: boolean | null
  /** 1-based position of the first covering category in the answer, as ranked by the model */
  rank: number | null
  picks: number
}

export function scoreMatch (covering: string[] | undefined, picked: string[]): MatchScore {
  if (!covering) return { hit: null, rank: null, picks: picked.length }
  const at = picked.findIndex((path) => covering.includes(path))
  return { hit: at !== -1, rank: at === -1 ? null : at + 1, picks: picked.length }
}

/** Answer-key paths the fetched checklist no longer has: an upstream rename makes the key stale, not the model wrong. */
export function staleKeyPaths (answerKey: Record<string, string[]>, selectable: string[]): string[] {
  const known = new Set(selectable)
  return [...new Set(Object.values(answerKey).flat())].filter((path) => !known.has(path))
}
