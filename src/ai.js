// AI provider routing shared by the manual logging flow and the Ask agent.
// Keys are loaded from .env at build time (see .env.example). Never commit real keys.
// In Vite, import.meta.env holds them. Under plain Node (scripts/test-agent.mjs), fall back to process.env.
const env = import.meta.env ?? (typeof process !== 'undefined' ? process.env : {});
export const GEMINI_API_KEY = env.VITE_GEMINI_API_KEY;
export const ANTHROPIC_API_KEY = env.VITE_ANTHROPIC_API_KEY;

/* ---------- multi-provider api routing ---------- */

async function callClaude(model, prompt, base64 = null, mediaType = null) {
  if (!ANTHROPIC_API_KEY) throw new Error('VITE_ANTHROPIC_API_KEY is not set');
  const content = [];
  
  if (base64) {
    content.push({
      type: 'image',
      source: { type: 'base64', media_type: mediaType || 'image/jpeg', data: base64 }
    });
  }
  
  // Claude doesn't have a strict JSON mode flag like Gemini, so we reinforce the instruction
  const strictPrompt = prompt + "\n\nRespond ONLY with a raw JSON object. Do not include markdown fences (```) or any other text.";
  content.push({ type: 'text', text: strictPrompt });

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
      'anthropic-dangerous-direct-browser-access': 'true' // Required since we are calling from a React client
    },
    body: JSON.stringify({
      model: model,
      max_tokens: 300,
      messages: [{ role: 'user', content }]
    })
  });

  if (!response.ok) throw new Error(`Claude HTTP ${response.status}`);
  const data = await response.json();
  
  return data.content[0].text;
}

async function callGemini(model, prompt, base64 = null, mediaType = null) {
  if (!GEMINI_API_KEY) throw new Error('VITE_GEMINI_API_KEY is not set');
  const parts = [{ text: prompt }];
  if (base64) {
    parts.push({
      inline_data: { mime_type: mediaType || 'image/jpeg', data: base64 }
    });
  }

  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: { response_mime_type: "application/json" }
    }),
  });

  if (!response.ok) throw new Error(`Gemini HTTP ${response.status}`);
  const data = await response.json();
  return data.candidates[0].content.parts[0].text;
}

// Returns both the raw text reply AND which model actually produced it, so
// callers (and ultimately the UI) can tell the user what answered — this
// matters since Claude can silently fail over to Gemini underneath.
async function multiProviderFetch(claudeModel, prompt, base64 = null, mediaType = null) {
  // 1. Try Claude First
  try {
    const text = await callClaude(claudeModel, prompt, base64, mediaType);
    return { text, model: claudeModel };
  } catch (claudeErr) {
    console.warn(`Claude (${claudeModel}) failed, falling back to Gemini 3.7 Flash...`, claudeErr);

    // 2. First Fallback: Gemini 3.7 Flash
    try {
      const text = await callGemini("gemini-3.7-flash", prompt, base64, mediaType);
      return { text, model: "gemini-3.7-flash" };
    } catch (gemini37Err) {
      console.warn("Gemini 3.7 Flash failed, falling back to Gemini 2.5 Flash...", gemini37Err);

      // 3. Ultimate Fallback: Gemini 2.5 Flash
      const text = await callGemini("gemini-2.5-flash", prompt, base64, mediaType);
      return { text, model: "gemini-2.5-flash" };
    }
  }
}

// Extracts the first {...} JSON object from a model response, tolerating any
// stray preamble/postamble text (e.g. "Sure, here's the estimate: {...}")
// that models are more prone to add when there's no image anchoring the
// response to "just describe this". Falls back to the raw text if no braces
// are found at all, so JSON.parse still throws a clear error upstream.
function extractJsonObject(rawText) {
  const cleaned = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) return cleaned;
  return cleaned.slice(start, end + 1);
}

// Updated to handle both text-only and image+text inputs
export async function analyzeFood(base64, mediaType, userContext) {
  const basePrompt = base64 
    ? 'You are a careful nutrition estimator. Look at this photo of food or drink and estimate its nutritional content for the visible portion or the label. Respond with ONLY a raw JSON object, no markdown fences, no commentary, no leading or trailing text of any kind, in exactly this shape: {"name": string, "kcal": number, "protein": number, "carbs": number, "fat": number, "sugar": number, "fiber": number, "note": string}. All values are grams except kcal, which is whole kilocalories. "note" is one short sentence describing your portion-size assumption. If multiple items are visible, combine them into a single entry and name it accordingly.'
    : 'You are a careful nutrition estimator. Estimate the nutritional content for this food based on the text description below. Your entire response must be a single raw JSON object and nothing else — no greeting, no explanation, no markdown fences, no leading or trailing text of any kind, in exactly this shape: {"name": string, "kcal": number, "protein": number, "carbs": number, "fat": number, "sugar": number, "fiber": number, "note": string}. All values are grams except kcal. "note" is your portion-size assumption.\n\nFood description:';
  
  const finalPrompt = base64
    ? (userContext ? `User note: ${userContext}. ${basePrompt}` : basePrompt)
    : `${basePrompt} ${userContext}`;
  
  // Use Sonnet for images and complex food evaluations
  const { text: rawText, model: usedModel } = await multiProviderFetch("claude-sonnet-5", finalPrompt, base64, mediaType);
  
  // Robust to any stray preamble/postamble text around the JSON object
  const cleanedText = extractJsonObject(rawText);
  const parsed = JSON.parse(cleanedText);
  
  return {
    name: String(parsed.name || 'Food item'),
    kcal: Math.round(Number(parsed.kcal) || 0),
    protein: Math.round(Number(parsed.protein) || 0),
    carbs: Math.round(Number(parsed.carbs) || 0),
    fat: Math.round(Number(parsed.fat) || 0),
    sugar: Math.round(Number(parsed.sugar) || 0),
    fiber: Math.round(Number(parsed.fiber) || 0),
    note: String(parsed.note || ''),
    model: usedModel,
  };
}

export async function analyzeExercise(query, goals) {
  const prompt = `You are a sports science calculator. Estimate the calories burned for this activity: "${query}". 
  User profile: ${goals.weight}kg, ${goals.height}cm, ${goals.age} years old, ${goals.gender}. 
  Use standard MET formulas. Respond with ONLY a raw JSON object, no markdown fences, no commentary, in exactly this shape: {"activity": string, "kcal": number, "duration_minutes": number}.`;
  
  // Use Haiku for rapid, text-only math calculations to save costs
  const { text: rawText, model: usedModel } = await multiProviderFetch("claude-haiku-4-5-20251001", prompt);
  
  const cleanedText = extractJsonObject(rawText);
  const parsed = JSON.parse(cleanedText);
  
  return {
    activity: String(parsed.activity || 'Workout'),
    kcal: Math.round(Number(parsed.kcal) || 0),
    duration: Math.round(Number(parsed.duration_minutes) || 0),
    model: usedModel,
  };
}
