import { copyFileSync, rmSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { PlacedHome } from "../../../tests/helpers/placedHome";
import { model, placedWorldHooks, world } from "../../../tests/helpers/placedWorld";
import { PlacedTasks } from "../helper/placedTasks";
import { crewmatePlacedDir } from "../paths";
import { PlacedLedger } from "./placedLedger";

// Intent (INF-18772): after a power cut takes the home's newest database saves, and with them its
// count of a task's tool completions, the task's next message there is still heard to its end, with
// nothing repaired by hand. Real home, computer, connection and Pi over the stub model
// (`placedWorld.ts`).

// Integration budget (docs/test-cohorts.md): two computers and a restart of the home.
vi.setConfig({ testTimeout: 15_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

placedWorldHooks({ now: () => Date.now(), reset: () => vi.restoreAllMocks() });

const TASK = "t-placed";

type World = Awaited<ReturnType<typeof world>>;

/** What the computer counts and has let go of, as its own folder keeps it. */
const there = (at: World) => new PlacedTasks(at.dataDir).state(TASK);

/** The home's saved place for the task now. */
const placeAtHome = (home: PlacedHome) =>
  new PlacedLedger(crewmatePlacedDir(home.paths, TASK)).place();

const outcome = (at: World) => at.home().tasks.get(TASK)?.outcome;

/** How often an outcome or a progress note was heard here, across the home's restarts. */
const heard = (at: World, words: string) =>
  at.home().db.prepare("SELECT 1 FROM task_events WHERE task_id = ? AND text = ?").all(TASK, words)
    .length;

/** Says `text` to the task and waits until its turn's outcome is heard here and it ended. */
async function turn(at: World, text: string, words: string): Promise<void> {
  await at.home().supervisor.steer.steerCrewmate(TASK, text);
  await expect.poll(() => outcome(at)).toBe(words);
  await expect.poll(() => at.home().tasks.get(TASK)?.activity).toBe("idle");
}

/** The first turn heard, its place in the file and its events let go of there. */
async function firstTurn(at: World): Promise<number> {
  await at.start(TASK);
  await expect.poll(() => outcome(at)).toBe("Made the footer blue.");
  await expect.poll(() => there(at).kept).toBe(there(at).seq);
  const { kept } = placeAtHome(at.home());
  expect(kept).toBeGreaterThan(0);
  await expect.poll(() => there(at).kept).toBe(kept);
  return kept;
}

describe("a home that lost its count of a task's tool completions (INF-18772)", () => {
  // The database is not synced at each save, so a cut can take its newest and leave the place:
  // the count of the task's tool completions with them, which refused every later event.
  it("hears the next message's tools and end after a power cut lost the database's newest saves", async () => {
    const at = await world();
    const note = (text: string) => ({ tools: [{ name: "note_progress", args: { text } }] });
    model([
      { text: "Made the footer blue." },
      note("Reading the header."),
      { text: "Made the header blue." },
      note("Reading the border."),
      { text: "Made the border blue." },
    ]);
    await firstTurn(at);
    const file = at.home().db.name;
    const saved = `${file}-before-the-cut`;
    await at.home().db.backup(saved);
    await turn(at, "Make the header blue.", "Made the header blue.");
    await expect.poll(() => there(at).kept).toBe(there(at).seq);
    await at.restartHome(() => {
      for (const left of ["-wal", "-shm"]) rmSync(`${file}${left}`, { force: true });
      copyFileSync(saved, file);
    });
    expect(outcome(at)).toBe("Made the footer blue.");
    await turn(at, "Make the border blue.", "Made the border blue.");
    expect(heard(at, "Reading the border.")).toBe(1);
  });
});
