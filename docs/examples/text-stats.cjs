// Optional, offline stdio example. Start via node.exe with the absolute path
// of this script as its only argument. It reads no files and uses no network.
const readline = require("node:readline");
const inputSchema = {
  type: "object",
  properties: { text: { type: "string", description: "Text to measure" } },
  required: ["text"],
  additionalProperties: false,
};
const tool = {
  name: "text_stats",
  description: "Count words separated by whitespace and Unicode code points.",
  inputSchema,
};
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const reply = (result) =>
    console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
  const fail = (code, message) =>
    console.log(
      JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }),
    );
  if (method === "initialize")
    return reply({
      protocolVersion: "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: { name: "text-stats", version: "1.0.0" },
    });
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools: [tool] });
  if (method !== "tools/call") return fail(-32601, "Method not found");
  const text = params?.arguments?.text;
  if (
    params?.name !== tool.name ||
    typeof text !== "string" ||
    Object.keys(params.arguments).length !== 1
  )
    return fail(-32602, "Expected a single text argument");
  const words = text.match(/\S+/gu)?.length ?? 0;
  reply({
    content: [
      {
        type: "text",
        text: words + " words, " + [...text].length + " code points",
      },
    ],
  });
});
