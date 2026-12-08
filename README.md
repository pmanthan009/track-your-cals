# Health Tracker (Track Your Cals)

A mobile-first calorie and nutrition tracker built with React + Vite and packaged as an Android app with Capacitor. You can log a meal by snapping a photo or typing a description, and an AI model estimates calories and macros for you.

## Features

- **AI food logging**: take a photo of a meal or nutrition label, or type a description, to get estimated calories, protein, carbs, fat, sugar and fiber.
- **AI exercise logging**: describe a workout and get a MET-based calorie-burn estimate from your weight, height, age and gender.
- **Steps tracking**: calories burned are worked out from your step count and stride.
- **Daily goals**: set targets for calories, each macro and steps.
- **History**: browse past days, edit entries, or re-add foods and exercises.
- **Backup & restore**: export your data to a JSON file and import it again.
- **Multi-provider fallback**: Claude is tried first, then Gemini 3.7 Flash, then Gemini 2.5 Flash.

## AI agent

**Captain Macro** is the app's built-in agent, a chat backed by Claude tool use ([src/agent.js](src/agent.js)). Tap the shield button at the bottom right to open it. You type something like *"I had a burrito and a latte, am I still under my protein goal?"*. Claude decides which tools to call, the app runs them against your local log, and Claude answers with the results.

| Tool | What it does |
|---|---|
| `log_meal(description)` | Estimates nutrition with the same text-to-nutrition call as the manual flow, then saves the entry to today's log |
| `get_today_totals()` | Returns today's meals and total calories, protein, carbs, fat, sugar and fiber |
| `check_daily_goal(nutrient)` | Returns the goal, today's total and what's left (or how far over) for one nutrient |

Example:

> **You:** I had a burrito and a latte, am I still under my protein goal?
> **Captain Macro:** I logged your burrito (18 g protein) and your latte (10 g protein). You're at 38 g of protein today, still 82 g short of your 120 g target.
> `Used: log_meal → log_meal → check_daily_goal`

The "Used" line under each reply shows which tools the agent picked.

How it works:

- **Agent loop.** The app sends the conversation and the tool definitions to the Messages API. While the response has `stop_reason: "tool_use"`, it runs each requested tool and sends the outputs back as `tool_result` blocks, until Claude returns a final text answer.
- **Step limit.** A single question can use at most 5 tool calls, so a confused model can't loop forever.
- **Failures.** If Claude is unreachable, the chat shows a message, and the normal **+** logging flow (with its Gemini fallback) keeps working. If a tool fails, the error goes back to Claude as a tool error so it can explain what went wrong.
- **Model.** The agent uses Claude Opus 5.5 at low effort. If a request is declined by a safety classifier, the API's server-side fallback retries it on another model.

To test which tools the agent picks for a set of prompts (this makes real API calls):

```bash
node --env-file=.env scripts/test-agent.mjs
```

## Tech stack

- React 19 + Vite
- Capacitor 8 (Android, Filesystem, Share, Status Bar)
- lucide-react icons
- Anthropic Claude API and Google Gemini API

## Getting started

### Prerequisites

- Node.js 20+
- Android Studio (only needed for the Android build)
- An [Anthropic API key](https://console.anthropic.com/) and/or a [Gemini API key](https://aistudio.google.com/apikey)

### Setup

```bash
git clone <your-repo-url>
cd health-tracker
npm install
cp .env.example .env
```

Open `.env` and fill in your keys:

```
VITE_ANTHROPIC_API_KEY=your-anthropic-key
VITE_GEMINI_API_KEY=your-gemini-key
```

### Run in the browser

```bash
npm run dev
```

### Build the Android app

```bash
npm run build
npx cap sync android
npx cap open android
```

Then build or run the app from Android Studio.

## Security note

The API keys are read from `.env` at **build time** and inlined into the JavaScript bundle. That keeps them out of the source code and out of git, but anyone who has a built copy of the app (`dist/` or the APK) can pull them out. Because of this:

- Never commit `.env`, `dist/`, or APK files (they are already in `.gitignore`).
- Don't share built APKs publicly while they contain your personal keys.
- Set spending limits on your API keys.
- For a public release, send AI requests through a small backend proxy that holds the keys, instead of calling the APIs from the app.

## Project structure

```
├── scripts/
│   └── test-agent.mjs # Prompt tests for Captain Macro
├── src/
│   ├── App.jsx        # UI, state, styles
│   ├── ai.js          # Claude/Gemini nutrition and exercise estimates
│   ├── agent.js       # Captain Macro: tools, schemas, tool-use loop
│   └── main.jsx       # React entry point
├── android/           # Capacitor Android project
├── capacitor.config.json
├── index.html
├── .env.example       # Template for the API keys
└── package.json
```

## Data storage

All logs and goals are kept on the device in `localStorage`. Nothing is sent anywhere except the food and exercise prompts (and photos) sent to the AI provider for estimation.
