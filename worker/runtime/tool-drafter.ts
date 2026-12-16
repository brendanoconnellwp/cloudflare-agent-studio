import { assertPublicUrl, DEFAULT_MODEL_ID, referencedSecrets, ToolInput, type DraftToolResult } from "@agent-studio/schema";
import { createAI, type CloudflareLanguageModelId as ModelId } from "agents/models/ai-sdk";
import { generateText } from "ai";

const MAX_DOCS_CHARS = 24_000;

const SYSTEM = `You turn a plain-language request into an HTTP function tool for an AI agent platform.
Reply with ONE JSON object and nothing else (no prose, no code fences):

{
  "name": "snake_case_verb_noun",            // letters, digits, _ ; starts with a letter; max 64
  "description": "When and why the agent should call this tool, and what it returns. Mention units and code meanings.",
  "inputSchema": { "type": "object", "properties": { "<arg>": { "type": "string|number|integer|boolean|array", "description": "..." } }, "required": ["<arg>"] },
  "config": {
    "method": "GET|POST|PUT|PATCH|DELETE",
    "url": "https://... may contain {{args.name}} (URL-encoded) and {{secret.NAME}}",
    "headers": [ { "name": "Authorization", "value": "Bearer {{secret.SOME_API_KEY}}" } ],
    "bodyTemplate": "",                       // usually empty; see rules
    "timeoutMs": 15000
  },
  "sampleArgs": { "<arg>": "realistic example value" },
  "secretsNeeded": ["SOME_API_KEY"],
  "notes": "One or two short sentences for a NON-technical person: what the tool does, and anything they must do first (e.g. 'Create a free key at example.com/account and save it on the Secrets page as SOME_API_KEY.'). No jargon."
}

Rules:
- Use a real, documented, public API endpoint. If the person names no service, prefer a reliable free API that needs no key.
- Never invent credentials. Anything secret goes through {{secret.UPPER_SNAKE_NAME}} and is listed in secretsNeeded.
- For GET and DELETE, every argument not used in the URL is added to the query string automatically, so keep fixed query parameters in the URL and leave argument parameters out of it.
- For POST/PUT/PATCH with an empty bodyTemplate, the arguments are sent as the JSON body as-is. Only write a bodyTemplate when the API needs a different shape; inside it, a quoted "{{args.x}}" keeps arrays/numbers as JSON.
- Keep inputs minimal: only what the agent must decide per call. Give every property a description.
- Ask for fixed options in the URL (units, language, format=json) so responses are compact and readable.`;

const EXAMPLE = `Example request: "get the weather forecast for a location"
Example reply:
{"name":"get_weather_forecast","description":"Current conditions and a 3-day forecast for a latitude/longitude. Temperatures in °C, wind in km/h. weather_code is a WMO code (0 clear, 1-3 partly cloudy, 45-48 fog, 51-67 rain, 71-77 snow, 95-99 thunderstorm).","inputSchema":{"type":"object","properties":{"latitude":{"type":"number","description":"Latitude in degrees"},"longitude":{"type":"number","description":"Longitude in degrees"}},"required":["latitude","longitude"]},"config":{"method":"GET","url":"https://api.open-meteo.com/v1/forecast?current=temperature_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=3","headers":[],"bodyTemplate":"","timeoutMs":10000},"sampleArgs":{"latitude":38.72,"longitude":-9.14},"secretsNeeded":[],"notes":"Gets live weather from Open-Meteo, a free service. Nothing to set up."}`;

/** Readable text from a docs page, capped. */
async function fetchDocs(raw: string): Promise<string> {
  const url = assertPublicUrl(raw);
  const res = await fetch(url, { headers: { "user-agent": "agent-studio/1.0", accept: "text/html,text/plain,application/json,*/*" }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`The docs link returned ${res.status}.`);
  const text = (await res.text())
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, MAX_DOCS_CHARS);
}

function extractJson(text: string): unknown {
  const cleaned = text.replace(/```(?:json)?/gi, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The model did not return a tool definition.");
  return JSON.parse(cleaned.slice(start, end + 1));
}

export async function draftTool(env: Env, request: string, docsUrl?: string): Promise<DraftToolResult> {
  let docs = "";
  if (docsUrl) {
    try {
      docs = await fetchDocs(docsUrl);
    } catch (e) {
      return { error: `Couldn't read the docs link: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  const ai = createAI({ binding: env.AI, id: env.AI_GATEWAY_ID, metadata: { tenant: env.TENANT_ID, feature: "tool-drafter" } });
  const model = ai(DEFAULT_MODEL_ID as ModelId);

  let prompt = `${EXAMPLE}\n\nRequest: ${request}`;
  if (docs) prompt += `\n\nAPI documentation (from ${docsUrl}):\n${docs}`;

  for (let attempt = 0; attempt < 2; attempt++) {
    const { text } = await generateText({ model, system: SYSTEM, prompt, temperature: 0.2, maxOutputTokens: 2500 });
    try {
      const raw = extractJson(text) as Record<string, unknown>;
      const parsed = ToolInput.safeParse(raw);
      if (!parsed.success) throw new Error(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
      const tool = parsed.data;
      if (!tool.config.bodyTemplate) delete tool.config.bodyTemplate;
      return {
        tool,
        sampleArgs: raw.sampleArgs && typeof raw.sampleArgs === "object" ? (raw.sampleArgs as Record<string, unknown>) : {},
        secretsNeeded: referencedSecrets(tool.config),
        notes: typeof raw.notes === "string" ? raw.notes.slice(0, 600) : undefined,
      };
    } catch (e) {
      // One retry with the problem spelled out.
      prompt += `\n\nYour previous reply was invalid (${e instanceof Error ? e.message : String(e)}). Reply again with only the corrected JSON object.`;
    }
  }
  return { error: "Couldn't draft a tool from that. Try describing it differently, or add a link to the API's docs." };
}
