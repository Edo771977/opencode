export * as SubagentCompletion from "./subagent-completion.js"

import { Effect } from "effect"
import { BackgroundResult } from "./background-result.js"
import type { Job } from "../job.js"
import type { SessionBackground } from "./background.js"
import type { SessionMessage } from "./message.js"
import type { SessionSchema } from "./schema.js"
import { SubagentOutput } from "./subagent-output.js"

export const NO_TEXT = "Subagent completed without a text response."

export type RunningBackgroundItem = SessionBackground.OutstandingItem

/** A Session handle narrow enough for both Session.Service and SessionExecution to deliver a report. */
export interface SyntheticSession<E = never> {
  readonly synthetic: (input: {
    readonly id?: SessionMessage.ID
    readonly sessionID: SessionSchema.ID
    readonly text: string
    readonly description?: string
    readonly metadata?: SessionSchema.Metadata
  }) => Effect.Effect<unknown, E>
}

/** Joins the text of one or more assistant messages in order with a blank line, or NO_TEXT when none has text. */
export function texts(messages: ReadonlyArray<SessionMessage.Info>) {
  return (
    messages
      .flatMap((message) =>
        message.type === "assistant"
          ? message.content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .filter((text) => text.length > 0)
          : [],
      )
      .join("\n\n") || NO_TEXT
  )
}

/** `value` on one line, with runs of whitespace collapsed. */
export const clean = (value: string) => value.replace(/\s+/g, " ").trim()

/** `value` cut to at most `max` characters, ending with an ellipsis when cut, never splitting a surrogate pair. */
export const truncate = (value: string, max: number) => {
  const chars = Array.from(value)
  return chars.length <= max ? value : `${chars.slice(0, max - 1).join("")}…`
}

const STILL_RUNNING = "\n\nBackground work still running:\n"

/** Appends the background work a child left running to its report body. */
export function formatBody(
  body: string,
  childSessionID: SessionSchema.ID,
  background?: ReadonlyArray<RunningBackgroundItem>,
): string {
  if (!background || background.length === 0) return body
  return `${body}${STILL_RUNNING}${background.map((item) => line(item, childSessionID)).join("\n")}`
}

/** One running background item as a list line, naming the session it runs in when that is not `owner`. */
export function line(item: RunningBackgroundItem, owner: SessionSchema.ID) {
  const location = item.sessionID !== owner ? `, in ${item.sessionID}` : ""
  if (item.kind === "codemode") return `- Code Mode script (${item.jobID}${location})`
  if (item.kind === "shell") return `- shell (${item.shellID}${location}): ${clean(item.command)}`
  if (item.kind === "image") return `- image (${item.model}${location}): ${item.path}`
  if (item.kind === "video") return `- video (${item.path}${location})`
  return `- subagent (${item.agent}, sessionID: ${item.childSessionID}): ${clean(item.description)}`
}

/** Checks an answer against the fields its caller declared. */
export function declared(
  output: string,
  fields: readonly SubagentOutput.Field[] | undefined,
  sessionID: SessionSchema.ID,
): { readonly ok: true; readonly text: string } | { readonly ok: false; readonly message: string } {
  if (!fields?.length) return { ok: true, text: output }
  const parsed = SubagentOutput.parse(output, fields)
  if (!parsed.ok) return { ok: false, message: SubagentOutput.failure(sessionID, parsed.error, output) }
  return { ok: true, text: JSON.stringify(parsed.value, null, 2) }
}

export const deliver = Effect.fnUntraced(function* <E>(
  sessions: SyntheticSession<E>,
  jobs: Pick<Job.Interface, "completeBackground">,
  input: Pick<Job.Info, "status" | "output" | "error" | "notificationID"> & {
    recovery: Extract<Job.Recovery, { kind: "subagent" }>
  },
) {
  if (input.status === "running") return
  const recovery = input.recovery
  const checked =
    input.status === "completed"
      ? declared(input.output ?? NO_TEXT, recovery.output, recovery.childSessionID)
      : undefined
  // An answer missing its declared fields is an error, in the tag and in the metadata alike.
  const status = checked?.ok === false ? "error" : input.status
  const body = checked
    ? checked.ok
      ? checked.text
      : checked.message
    : input.status === "error"
      ? (input.error ?? "Subagent failed")
      : (input.output ?? input.error ?? "Subagent cancelled")
  // AGENTS.md: a report says what the child left running. Only the model-facing tag says "running":
  // the job and the message metadata keep the period's real status.
  const state = status === "completed" && recovery.outstanding?.length ? "running" : status
  const formatted = formatBody(body, recovery.childSessionID, recovery.outstanding)
  yield* sessions.synthetic({
    ...(input.notificationID ? { id: input.notificationID } : {}),
    sessionID: recovery.parentSessionID,
    description: recovery.description,
    text: BackgroundResult.render(
      `kind="subagent" sessionID="${recovery.childSessionID}" state="${state}" description="${recovery.description}"`,
      formatted,
    ),
    metadata: { source: "subagent", childID: recovery.childSessionID, agent: recovery.agent, state: status },
  })
  if (input.notificationID) yield* jobs.completeBackground(input.notificationID)
})
