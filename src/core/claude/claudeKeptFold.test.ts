import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  scriptedClaudeFactory,
  scriptedClaudeQuery,
  scriptedRecordsFlushed,
} from "../../../tests/helpers/scriptedClaudeQuery";
import { seatSpec } from "../../../tests/helpers/seatSession";
import type { SessionEvent } from "../session/session";
import { encodeClaudeProjectDir } from "./claudeTranscript";

afterEach(scriptedRecordsFlushed);

type Row = Record<string, unknown>;

const PROMPT = "Read the list.";
const STEER = "Now the second list.";
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const said = (uuid: string, content: unknown): Row => ({
  type: "user",
  uuid,
  message: { role: "user", content },
});
const steered = (uuid: string, source: string, prompt: unknown): Row => ({
  type: "attachment",
  uuid,
  attachment: { type: "queued_command", source_uuid: source, prompt },
});

/**
 * The client's boundary names the transcript rows its fold kept. A prompt's
 * row has the uuid the session gave it; a steer folded into a turn has a row
 * of its own that names that uuid as its source (measured on 2.1.357). The
 * steer here is acknowledged only after the boundary.
 */
async function foldKeeping(
  role: "seat" | "crewmate",
  rows: (ids: { prompt: string; steer: string }) => Row[],
  kept: string[] | undefined,
) {
  const configDir = scratchDir("infinitary-claude-kept-fold-");
  const binding = { backend: "claude", accountId: "claude" } as const;
  const spec =
    role === "seat"
      ? seatSpec({
          cwd: configDir,
          sessionsDir: join(configDir, "seat"),
          binding,
          model: { provider: "anthropic-claude", id: "claude-opus-5-5" },
          tools: [],
        })
      : codingSpec({ binding, cwd: "/worktree" });
  const { factory, harness } = scriptedClaudeQuery({
    onInput: (message, emit) => {
      if (harness().inputs.length > 1) return;
      emit({ type: "system", subtype: "session_state_changed", state: "running" });
      emit({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
    },
  });
  const session = await scriptedClaudeFactory({ configDir, query: factory }).open(spec);
  const events: SessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  try {
    const turn = session.prompt(PROMPT);
    await expect.poll(() => events.some(({ type }) => type === "input_read")).toBe(true);
    await session.steer(STEER);
    await expect.poll(() => harness().inputs.length).toBe(2);
    const [prompt = "", steer = ""] = harness().inputs.map(({ uuid }) => String(uuid));
    const folder = join(configDir, "projects", encodeClaudeProjectDir(spec.cwd));
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, `${session.sessionId}.jsonl`),
      rows({ prompt, steer })
        .map((row) => `${JSON.stringify(row)}\n`)
        .join(""),
    );
    const preserved = kept?.map((row) => (row === "prompt" ? prompt : row));
    harness().emit({
      type: "system",
      subtype: "compact_boundary",
      compact_metadata: {
        trigger: "auto",
        pre_tokens: 160000,
        ...(preserved ? { preserved_messages: { anchor_uuid: "anchor", uuids: preserved } } : {}),
      },
    });
    harness().emit({ type: "user", isReplay: true, uuid: steer, message: { content: STEER } });
    harness().emit({ type: "result", subtype: "success", is_error: false, result: "Done." });
    harness().emit({ type: "system", subtype: "session_state_changed", state: "idle" });
    await turn;
    const name = { [`id:${prompt}`]: "prompt", [`id:${steer}`]: "steer" };
    return events.flatMap((event): unknown[] => {
      if (event.type === "input_read") return [`read ${name[event.entry ?? ""]}`];
      if (event.type !== "context_compacted") return [];
      return [
        { kept: event.kept?.map(({ entry, textSha256 }) => [name[entry] ?? entry, textSha256]) },
      ];
    });
  } finally {
    session.dispose();
    await session.closed();
  }
}

const both = (ids: { prompt: string; steer: string }) => [
  said(ids.prompt, PROMPT),
  { type: "assistant", uuid: "reply", message: { role: "assistant", content: [] } },
  steered("row", ids.steer, STEER),
];

it("names the inputs a seat's fold kept with their text, and leaves out every other row", async () => {
  expect(await foldKeeping("seat", both, ["prompt", "row", "reply", "unknown"])).toEqual([
    "read prompt",
    "read steer",
    {
      kept: [
        ["prompt", digest(PROMPT)],
        ["steer", digest(STEER)],
      ],
    },
  ]);
});

it("says a steer the fold dropped was read before it, though its acknowledgement comes after", async () => {
  expect(await foldKeeping("seat", both, ["prompt"])).toEqual([
    "read prompt",
    "read steer",
    { kept: [["prompt", digest(PROMPT)]] },
  ]);
});

it("leaves a steer the transcript does not hold to be read after the fold", async () => {
  const rows = (ids: { prompt: string }) => [said(ids.prompt, PROMPT)];
  expect(await foldKeeping("seat", rows, ["prompt"])).toEqual([
    "read prompt",
    { kept: [["prompt", digest(PROMPT)]] },
    "read steer",
  ]);
});

it("gives the digest of the text that stands when the fold kept a shortened row", async () => {
  const rows = (ids: { prompt: string }) => [said(ids.prompt, "Read")];
  expect(await foldKeeping("seat", rows, ["prompt"])).toContainEqual({
    kept: [["prompt", digest("Read")]],
  });
});

it("reads only the end of a long transcript", async () => {
  const rows = (ids: { prompt: string }) => [
    said(ids.prompt, PROMPT),
    said("long", "x".repeat(5 * 1024 * 1024)),
    said("last", "é"),
  ];
  expect(await foldKeeping("seat", rows, ["prompt", "last"])).toContainEqual({
    kept: [["id:last", digest("é")]],
  });
});

it.each([
  ["a fold that kept nothing", "seat", undefined],
  ["a fold that kept no input", "seat", ["reply", "unknown"]],
  ["a crewmate's fold", "crewmate", ["prompt"]],
] as const)("says nothing was kept for %s", async (_what, role, kept) => {
  expect(await foldKeeping(role, both, kept && [...kept])).toContainEqual({ kept: undefined });
});
