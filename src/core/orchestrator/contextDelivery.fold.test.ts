import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ContextDelivery, type ContextSection } from "./contextDelivery";

/**
 * A fold can keep the last complete context word for word beside its summary
 * (issue #984). The model then still holds what it read, and a second copy
 * fills the conversation until it folds again.
 */

const digests = new Map<string, string>();
/** The named inputs as a fold that kept their text reports them. */
const kept = (...entries: string[]) =>
  entries.map((entry) => ({ entry, textSha256: digests.get(entry) ?? "" }));

const crew = (rows: Record<string, string>): Record<string, ContextSection> => ({
  crew: {
    kind: "rows",
    rows: Object.entries(rows).map(([id, status]) => ({ id, value: { task_id: id, status } })),
  },
});

function serve(
  delivery: ContextDelivery,
  sections: Record<string, ContextSection>,
  entry: string | undefined,
): { complete: boolean; payload: Record<string, unknown> } {
  const { payload, complete, offer } = delivery.render(sections);
  const body = `${entry} ${JSON.stringify(payload)}`;
  delivery.offer(body, offer);
  delivery.expect(body);
  const textSha256 = createHash("sha256").update(body).digest("hex");
  if (entry) digests.set(entry, textSha256);
  delivery.read(textSha256, entry);
  return { complete, payload };
}

describe("ContextDelivery across a fold", () => {
  it("serves only what changed when the fold kept every input the view was read from", () => {
    const delivery = new ContextDelivery();
    serve(delivery, crew({ t1: "running", t2: "idle" }), "id:a");
    serve(delivery, crew({ t1: "paused", t2: "idle" }), "id:b");
    delivery.fold(kept("id:other", "id:a", "id:b"));
    expect(serve(delivery, crew({ t1: "paused", t3: "running" }), "id:c")).toEqual({
      complete: false,
      payload: { crew: { changed: [{ task_id: "t3", status: "running" }], removed: ["t2"] } },
    });
    // The next fold is judged by that input too.
    delivery.fold(kept("id:a", "id:b"));
    expect(delivery.completeNext).toBe(true);
  });

  it("keeps the view through one fold after another, for as long as each keeps it", () => {
    const delivery = new ContextDelivery();
    serve(delivery, crew({ t1: "running" }), "id:a");
    for (let fold = 0; fold < 3; fold += 1) {
      delivery.fold(kept("id:a"));
      expect(delivery.render(crew({ t1: "running" })).payload).toEqual({});
    }
  });

  it.each([
    ["kept nothing, or cannot say", undefined],
    ["dropped the complete context", ["id:b"]],
    ["dropped a change read since", ["id:a"]],
  ])("is complete again when the fold %s", (_what, entries) => {
    const delivery = new ContextDelivery();
    serve(delivery, crew({ t1: "running" }), "id:a");
    serve(delivery, crew({ t1: "paused" }), "id:b");
    delivery.fold(entries && kept(...entries));
    expect(serve(delivery, crew({ t1: "paused" }), "id:c")).toEqual({
      complete: true,
      payload: { crew: [{ task_id: "t1", status: "paused" }] },
    });
    // Only the new complete context counts from here.
    delivery.fold(kept("id:c"));
    expect(delivery.completeNext).toBe(false);
  });

  it("is complete again when a kept input's text is not what was read", () => {
    const delivery = new ContextDelivery();
    serve(delivery, crew({ t1: "running" }), "id:a");
    delivery.fold([{ entry: "id:a", textSha256: "shortened" }]);
    expect(delivery.completeNext).toBe(true);
  });

  it("is complete again when a read was not named", () => {
    const delivery = new ContextDelivery();
    serve(delivery, crew({ t1: "running" }), undefined);
    delivery.fold(kept("id:a"));
    expect(delivery.completeNext).toBe(true);
  });
});
