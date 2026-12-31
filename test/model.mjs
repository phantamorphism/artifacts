// A stand-in for Anthropic's API: it says what a test has written down, as the stream of events that the real one sends.

let calls = 0;
/** One answer. Blocks are { text } or { tool, input, id }, or a whole block. */
export function turn(blocks, stop = blocks.some((b) => b.tool) ? "tool_use" : "end_turn") {
  const events = [{ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "stand-in", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }];
  blocks.forEach((b, index) => {
    const add = (content_block, deltas) => events.push({ type: "content_block_start", index, content_block }, ...deltas.map((delta) => ({ type: "content_block_delta", index, delta })), { type: "content_block_stop", index });
    if (b.tool) add({ type: "tool_use", id: b.id ?? `toolu_${++calls}`, name: b.tool, input: {} }, JSON.stringify(b.input).match(/[\s\S]{1,40}/g).map((partial_json) => ({ type: "input_json_delta", partial_json })));
    else if (b.text !== undefined) add({ type: "text", text: "" }, b.text.match(/[\s\S]{1,12}/g).map((text) => ({ type: "text_delta", text })));
    else add(b, []);
  });
  events.push({ type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } }, { type: "message_stop" });
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
}
