import { describe, expect, it } from "vitest";
import { copyState } from "./copy-state";

const idle = { pending: false, refused: null, made: false };

describe("copyState (the copy dialog)", () => {
  it("promises a paused copy only until one is asked for", () => {
    expect(copyState(idle).startsPaused).toBe(true);
    // Refused before anything was made: it may be asked for again.
    expect(copyState({ ...idle, refused: { error: "changed_meanwhile" } })).toEqual({ over: false, startsPaused: true, askAgain: false, check: null });
    for (const state of [{ pending: true }, { made: true }, { refused: { error: "network" } }, { refused: { error: "http_504" } }, { refused: { error: "copy_unknown" } }]) expect(copyState({ ...idle, ...state }).startsPaused).toBe(false);
  });

  it("asks for the result again while the answer is lost or the copy still runs", () => {
    for (const error of ["network", "http_502", "change_in_progress"]) expect(copyState({ ...idle, refused: { error } })).toEqual({ over: false, startsPaused: false, askAgain: true, check: { id: null } });
    // The server stopped half-way: another try could make a second copy.
    expect(copyState({ ...idle, refused: { error: "interrupted" } })).toMatchObject({ over: true, askAgain: false });
  });

  it("sends the member to Ads Manager for every copy nobody knows to be paused: to the copy, or to the list", () => {
    for (const error of ["copy_running", "copy_lost"]) expect(copyState({ ...idle, refused: { error } })).toEqual({ over: true, startsPaused: false, askAgain: false, check: { id: null } });
    for (const error of ["copy_unchecked", "copy_not_paused"]) expect(copyState({ ...idle, refused: { error, id: "9901" } })).toEqual({ over: true, startsPaused: false, askAgain: false, check: { id: "9901" } });
    expect(copyState({ ...idle, refused: { error: "copy_not_named", id: "9901" } }).check).toBeNull();
  });
});
