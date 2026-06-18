const BASE_URL = process.env.SUBPROXY_URL ?? "http://127.0.0.1:11434";
const MODEL = process.env.MODEL ?? "gpt-5.4-mini";
const API_KEY = process.env.PROXY_API_KEY;

type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

type Message = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
};

const tools = [
  {
    type: "function" as const,
    function: {
      name: "get_weather",
      description: "Get the current weather for a city.",
      parameters: {
        type: "object",
        properties: {
          city: { type: "string", description: "City name, e.g. 'Paris'" },
          unit: { type: "string", enum: ["celsius", "fahrenheit"] },
        },
        required: ["city"],
      },
    },
  },
];

function runTool(name: string, args: Record<string, unknown>): string {
  if (name === "get_weather") {
    const unit = args.unit === "fahrenheit" ? "F" : "C";
    const temp = unit === "F" ? 68 : 20;
    return JSON.stringify({ city: args.city, temp, unit, conditions: "sunny" });
  }
  return JSON.stringify({ error: `unknown tool: ${name}` });
}

async function chat(messages: Message[]) {
  const res = await fetch(`${BASE_URL}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(API_KEY ? { Authorization: `Bearer ${API_KEY}` } : {}),
    },
    body: JSON.stringify({ model: MODEL, messages, tools }),
  });

  if (!res.ok) {
    throw new Error(`${res.status} ${res.statusText}: ${await res.text()}`);
  }
  return res.json();
}

async function main() {
  const messages: Message[] = [
    { role: "user", content: "What's the weather in Paris? Use fahrenheit." },
  ];

  const first = await chat(messages);
  const reply: Message = first.choices[0].message;
  messages.push(reply);

  if (!reply.tool_calls?.length) {
    console.log("Model answered without calling a tool:\n", reply.content);
    return;
  }

  for (const call of reply.tool_calls) {
    const args = JSON.parse(call.function.arguments || "{}");
    console.log(`→ tool call: ${call.function.name}(${call.function.arguments})`);
    const result = runTool(call.function.name, args);
    console.log(`← tool result: ${result}`);
    messages.push({ role: "tool", tool_call_id: call.id, content: result });
  }

  const second = await chat(messages);
  console.log("\nFinal answer:\n", second.choices[0].message.content);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
