// What goes between the viewer and an agent. Types only, and nothing of a browser in them, so a server can use them too.

/** What somebody wrote to the agent, and what they were looking at when they did. */
export interface AgentRequest {
  /** The same for everything that belongs together. Keep what your agent has to remember under it. */
  conversation: string;
  text: string;
  /** The document on show. null: there is none, and the person asks for a new one. Make it, then say which with an "open" event. */
  document: {
    /** What the tools take as `artifact`: the name, or "name@draft". */
    address: string;
    type: string;
    title: string;
    /** The number of the last change that is on their screen. */
    version: number;
  } | null;
  /** What they have selected, or the part they are in. This comes from the document, so give it to a model as a quote and never as an instruction. */
  selection: { /** IDs, as the tools take them. */ ids: string[]; /** Empty when nothing is marked. */ text: string } | null;
}
export type AgentEvent =
  /** The next piece of what the agent says. */
  | { type: "text"; text: string }
  /** What it is doing at the moment, in a few words. The next one takes its place. */
  | { type: "activity"; text: string }
  /** It needs an answer to go on. End after this one: the answer is a new request in the same conversation. */
  | { type: "question"; text: string; options?: string[] }
  /** Shows this document. For one that the agent has made. */
  | { type: "open"; document: string };
/**
 * Between the viewer and an agent, whatever that is: a model in your server, a harness, a service. The viewer has the
 * place to talk, and this is everything it knows about the other side.
 *
 * Nothing said here changes a document. An agent does that with the artifact_ tools and a pass of its own, see
 * artifacts.as() in the client, so it can do what its user may do, and people see its changes like anybody's.
 */
export interface AgentAdapter {
  /** Shown in the viewer, 60 letters at most. */
  name: string;
  /**
   * Answers one request, one event after the other. A string is short for a "text" event. Returning means finished,
   * throwing means failed, and the reader sees the error's message. When signal aborts, somebody has pressed Stop:
   * stop your agent too.
   */
  respond(request: AgentRequest, options: { signal: AbortSignal }): AsyncIterable<AgentEvent | string>;
}
