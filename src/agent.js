// Captain Macro, the in-app agent: Claude picks among three app tools (log_meal, get_today_totals,
// check_daily_goal) to answer questions like "I had a burrito and a latte, am I
// still under my protein goal?". The loop runs in the browser against the same
// localStorage the rest of the app uses.
import { analyzeFood, ANTHROPIC_API_KEY } from './ai.js';

const AGENT_MODEL = 'claude-opus-5-5';
const MAX_TOOL_CALLS = 5; // a confused model can't loop forever

const DEFAULT_GOALS = { calories: 2000, protein: 120, carbs: 250, fat: 65, sugar: 50, fiber: 30 };
const NUTRIENTS = ['calories', 'protein', 'carbs', 'fat', 'sugar', 'fiber'];
const UNITS = { calories: 'kcal', protein: 'g', carbs: 'g', fat: 'g', sugar: 'g', fiber: 'g' };

/* ---------- storage (same keys and shape as App.jsx) ---------- */

function todayStr() {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (e) {
    return fallback;
  }
}

const readLogs = () => readJson('logs', {});
const readGoals = () => ({ ...DEFAULT_GOALS, ...readJson('goals', {}) });

function todayTotals() {
  const foods = (readLogs()[todayStr()] || {}).foods || [];
  const sum = (key) => foods.reduce((s, f) => s + (Number(f[key]) || 0), 0);
  return {
    foods,
    totals: {
      calories: sum('kcal'),
      protein: sum('protein'),
      carbs: sum('carbs'),
      fat: sum('fat'),
      sugar: sum('sugar'),
      fiber: sum('fiber'),
    },
  };
}

/* ---------- tools ---------- */

// Each tool reads and writes localStorage directly (not React state), so two
// log_meal calls in one turn never overwrite each other. onLogsChanged lets
// the UI pick up the new logs afterwards.
async function logMeal({ description }, { onLogsChanged }) {
  const food = await analyzeFood(null, null, description);
  const date = todayStr();
  const logs = readLogs();
  const dayLog = logs[date] || { foods: [], exercises: [], steps: 0 };
  const entry = {
    ...food,
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    time: new Date().toISOString(),
  };
  const updated = { ...logs, [date]: { ...dayLog, foods: [...(dayLog.foods || []), entry] } };
  localStorage.setItem('logs', JSON.stringify(updated));
  onLogsChanged?.(updated);
  return {
    logged: {
      name: food.name,
      calories: food.kcal,
      protein: food.protein,
      carbs: food.carbs,
      fat: food.fat,
      sugar: food.sugar,
      fiber: food.fiber,
      portion_assumption: food.note,
    },
  };
}

function getTodayTotals() {
  const { foods, totals } = todayTotals();
  return {
    date: todayStr(),
    meals_logged: foods.map((f) => ({ name: f.name, calories: f.kcal })),
    totals,
    units: UNITS,
  };
}

function checkDailyGoal({ nutrient }) {
  if (!NUTRIENTS.includes(nutrient)) {
    throw new Error(`Unknown nutrient "${nutrient}". Use one of: ${NUTRIENTS.join(', ')}.`);
  }
  const goal = Number(readGoals()[nutrient]) || 0;
  const current = todayTotals().totals[nutrient];
  const remaining = goal - current;
  return {
    nutrient,
    unit: UNITS[nutrient],
    goal,
    current,
    remaining: Math.max(0, remaining),
    over_by: Math.max(0, -remaining),
    status: remaining > 0 ? 'under_goal' : remaining === 0 ? 'at_goal' : 'over_goal',
  };
}

const TOOL_IMPLS = {
  log_meal: logMeal,
  get_today_totals: getTodayTotals,
  check_daily_goal: checkDailyGoal,
};

export const TOOLS = [
  {
    name: 'log_meal',
    description:
      "Estimate nutrition for food or drink the user says they ATE or DRANK and save it to today's log. " +
      'Call once per distinct item (e.g. "a burrito and a latte" is two calls). ' +
      'Only call when the user clearly reports eating something with enough detail to estimate; ' +
      'never for hypothetical questions like "how much protein is in an egg?" or "should I eat X?".',
    input_schema: {
      type: 'object',
      properties: {
        description: {
          type: 'string',
          description: 'The food item with any portion size the user gave, e.g. "large chicken burrito" or "12oz oat milk latte".',
        },
      },
      required: ['description'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: 'get_today_totals',
    description:
      "Get everything logged today: the list of meals and total calories, protein, carbs, fat, sugar and fiber. " +
      'Use for questions about what or how much the user has eaten today when no specific goal is asked about.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: 'check_daily_goal',
    description:
      "Compare today's total for one nutrient against the user's daily goal and return the goal, current total and what's left. " +
      'Use for any question about goals, targets, limits, remaining budget, or being over/under. Call once per nutrient asked about.',
    input_schema: {
      type: 'object',
      properties: {
        nutrient: { type: 'string', enum: NUTRIENTS, description: 'Which nutrient to check.' },
      },
      required: ['nutrient'],
      additionalProperties: false,
    },
    strict: true,
  },
];

function systemPrompt() {
  return `You are Captain Macro, the nutrition sidekick inside "Track Your Cals", a calorie and macro tracking app. Today is ${todayStr()}.

Use the tools to read and update the user's food log. Rules:
- If the user reports eating or drinking something, log each item with log_meal before answering.
- If a meal is too vague to estimate (e.g. "I had some food", "a snack"), do not log anything; ask one short clarifying question instead.
- For questions about goals or what's left, use check_daily_goal; for questions about today's intake, use get_today_totals. Never guess numbers you can look up.
- Protein and fiber goals are targets to reach; calories, carbs, fat and sugar goals are limits to stay under.
- If the request has nothing to do with food, nutrition, or this log, say briefly that you can only help with meals and nutrition goals, and do not call tools.

Reply in 1-3 short sentences of plain text (no markdown). Round numbers to whole grams/kcal. Lead with the facts; a light touch of upbeat superhero flavor is welcome, but never at the expense of clarity.`;
}

/* ---------- Claude call ---------- */

export class ClaudeUnavailableError extends Error {}

async function callClaude({ messages, tools }) {
  if (!ANTHROPIC_API_KEY) throw new ClaudeUnavailableError('VITE_ANTHROPIC_API_KEY is not set');
  let response;
  try {
    response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        // If a safety classifier declines, the API retries the request on a fallback model.
        'anthropic-beta': 'server-side-fallback-2026-07-01',
        'content-type': 'application/json',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: AGENT_MODEL,
        max_tokens: 16000,
        output_config: { effort: 'low' }, // short chat replies; keeps latency down
        fallbacks: 'default',
        system: systemPrompt(),
        tools,
        messages,
      }),
    });
  } catch (networkErr) {
    throw new ClaudeUnavailableError(`Network error: ${networkErr.message}`);
  }
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    // 4xx other than auth/rate limits means our request is wrong: surface it as a bug, not an outage.
    if (response.status >= 400 && response.status < 500 && ![401, 403, 429].includes(response.status)) {
      throw new Error(`Claude HTTP ${response.status}: ${body}`);
    }
    throw new ClaudeUnavailableError(`Claude HTTP ${response.status}: ${body}`);
  }
  return response.json();
}

async function runTool(name, input, ctx) {
  const impl = TOOL_IMPLS[name];
  if (!impl) throw new Error(`Unknown tool: ${name}`);
  return impl(input, ctx);
}

const textOf = (content) =>
  content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();

/* ---------- agent loop ---------- */

// history: messages from earlier turns (from a previous runAgent result).
// Returns { reply, toolsUsed, messages } — pass messages back as history next turn.
// On failure, throws; the caller's history is left untouched.
export async function runAgent(userText, { history = [], onLogsChanged, onToolCall } = {}) {
  const messages = [...history, { role: 'user', content: userText }];
  const toolsUsed = [];
  const ctx = { onLogsChanged };

  while (true) {
    const res = await callClaude({ messages, tools: TOOLS });
    // Append the full content (thinking blocks included) so the history stays valid.
    messages.push({ role: 'assistant', content: res.content });

    if (res.stop_reason === 'refusal') {
      return { reply: "Sorry, I can't help with that one.", toolsUsed, messages };
    }
    if (res.stop_reason !== 'tool_use') {
      return { reply: textOf(res.content) || 'Done.', toolsUsed, messages };
    }

    const results = [];
    let hitLimit = false;
    for (const block of res.content) {
      if (block.type !== 'tool_use') continue;
      if (toolsUsed.length >= MAX_TOOL_CALLS) {
        hitLimit = true;
        results.push({
          type: 'tool_result',
          tool_use_id: block.id,
          content: `Step limit of ${MAX_TOOL_CALLS} tool calls reached; this call was not run.`,
          is_error: true,
        });
        continue;
      }
      toolsUsed.push(block.name);
      onToolCall?.(block.name, block.input);
      try {
        const output = await runTool(block.name, block.input, ctx);
        results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(output) });
      } catch (err) {
        results.push({ type: 'tool_result', tool_use_id: block.id, content: `Error: ${err.message}`, is_error: true });
      }
    }
    // Every tool_use gets a result, all in one user message.
    messages.push({ role: 'user', content: results });

    if (hitLimit) {
      const partial = textOf(res.content);
      return {
        reply: (partial ? partial + ' ' : '') + `I stopped after ${MAX_TOOL_CALLS} tool calls. Try asking one thing at a time.`,
        toolsUsed,
        messages,
      };
    }
  }
}
