import { unanswered } from "./use-preview";

/** After these something exists at Meta or still may, so the dialog does not offer to copy again. */
export const FINAL = ["copy_incomplete", "copy_not_named", "copy_not_paused", "copy_unchecked", "copy_unknown", "copy_lost", "copy_running", "change_in_progress"];
/** Nobody knows that the copy is paused: a member has to look at Meta. */
const TO_CHECK = ["copy_not_paused", "copy_unchecked", "copy_lost", "copy_running"];

/**
 * What the copy dialog may say. `startsPaused`: that the copy will start paused, a promise only until it is asked for;
 * `check`: what to open in Ads Manager (`id` null: the copy's id is not known, so the account's list).
 */
export function copyState({ pending, refused, made }: { pending: boolean; refused: { error: string; id?: string } | null; made: boolean }): { over: boolean; startsPaused: boolean; check: { id: string | null } | null } {
  const over = made || (refused !== null && FINAL.includes(refused.error));
  return {
    over,
    startsPaused: !pending && !over && !(refused && unanswered(refused.error)),
    check: refused && TO_CHECK.includes(refused.error) ? { id: refused.id ?? null } : null,
  };
}
