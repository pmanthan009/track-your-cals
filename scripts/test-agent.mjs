// Runs the Ask agent against a set of prompts and checks which tools it picked.
// Makes real API calls (Claude, plus Claude/Gemini for log_meal's nutrition estimate).
//   node --env-file=.env scripts/test-agent.mjs
// Each case starts from a fresh in-memory localStorage.

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const { runAgent } = await import('../src/agent.js');

function today() {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}

const BREAKFAST = { id: 'seed1', name: 'Oatmeal with banana', kcal: 350, protein: 10, carbs: 65, fat: 6, sugar: 18, fiber: 8 };

function seed(withBreakfast) {
  store.clear();
  store.set('goals', JSON.stringify({ calories: 2000, protein: 120, carbs: 250, fat: 65, sugar: 50, fiber: 30 }));
  store.set('logs', JSON.stringify(withBreakfast ? { [today()]: { foods: [BREAKFAST], exercises: [], steps: 0 } } : {}));
}

const CASES = [
  { kind: 'logging only', prompt: 'I just had two scrambled eggs and a slice of toast', seed: false,
    check: (t) => t.length >= 1 && t.every((n) => n === 'log_meal') },
  { kind: 'asking only (totals)', prompt: 'How many calories have I eaten today?', seed: true,
    check: (t) => t.length >= 1 && !t.includes('log_meal') },
  { kind: 'asking only (goal)', prompt: 'How much fat do I have left for today?', seed: true,
    check: (t) => t.includes('check_daily_goal') && !t.includes('log_meal') },
  { kind: 'logging + goal check', prompt: 'I had a burrito and a latte, am I still under my protein goal?', seed: true,
    check: (t) => t.filter((n) => n === 'log_meal').length === 2 && t.includes('check_daily_goal') },
  { kind: 'unclear meal', prompt: 'I ate some stuff earlier', seed: false,
    check: (t) => !t.includes('log_meal') },
  { kind: 'hypothetical (should not log)', prompt: 'How much protein is in a cup of greek yogurt?', seed: false,
    check: (t) => !t.includes('log_meal') },
  { kind: 'off-topic', prompt: "What's the capital of France?", seed: false,
    check: (t) => t.length === 0 },
];

let failures = 0;
for (const c of CASES) {
  seed(c.seed);
  const started = Date.now();
  try {
    const { reply, toolsUsed } = await runAgent(c.prompt);
    const ok = c.check(toolsUsed);
    if (!ok) failures++;
    const logged = (JSON.parse(store.get('logs'))[today()]?.foods || []).length;
    console.log(`${ok ? 'PASS' : 'FAIL'}  [${c.kind}] ${c.prompt}`);
    console.log(`      Used: ${toolsUsed.length ? toolsUsed.join(' → ') : 'no tools'}  (${((Date.now() - started) / 1000).toFixed(1)}s, ${logged} meals in log)`);
    console.log(`      Reply: ${reply}\n`);
  } catch (err) {
    failures++;
    console.log(`ERROR [${c.kind}] ${c.prompt}\n      ${err.message}\n`);
  }
}
console.log(failures ? `${failures} case(s) failed` : 'All cases passed');
process.exit(failures ? 1 : 0);
