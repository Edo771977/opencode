// P-FILE helper for E.4, driven by crates/tui/tests/all/attach.rs. Run it from <ts-root>/packages/tui with
// OpenTUI's Solid preload, as parity/lib/provider.ts says.
//
//   bun E.4-stash.ts <ts-root> <state>    stdin: [op]; the real PromptStashProvider on <state>
//
// An op is {list: true}, which prints the entries' texts, {push: prompt}, {pop: true}, which prints the
// popped text or null, or {remove: index}, which removes the entry at that index of the list. The provider loads
// <state>/prompt-stash.jsonl first. Prints one JSON array of results.

import { mount } from "../lib/provider"

const [root, state] = process.argv.slice(2)
if (!root || !state) throw new Error("usage: E.4-stash.ts <ts-root> <state>")

const ops = await Bun.stdin.json()

type Entry = { prompt: { text: string }; timestamp: number }
const { app, value: stash } = await mount<{
  loaded: Promise<void>
  list(): Entry[]
  push(entry: { prompt: unknown }): Promise<void>
  pop(): Promise<Entry | undefined>
  remove(entry: Entry): Promise<Entry | undefined>
}>(root, "./prompt/stash", "PromptStashProvider", "usePromptStash", {
  cwd: state,
  home: state,
  state,
  worktree: state,
})
// Each edit reads, changes and writes the file under the lock the Rust TUI takes, and settles once written.
await stash.loaded

const output: unknown[] = []
for (const op of ops) {
  if (op.list) output.push(stash.list().map((entry) => entry.prompt.text))
  if (op.push) await stash.push({ prompt: op.push })
  if (op.pop) output.push((await stash.pop())?.prompt.text ?? null)
  if (op.remove !== undefined) await stash.remove(stash.list()[op.remove])
}
app.renderer.destroy()
console.log(JSON.stringify(output))
