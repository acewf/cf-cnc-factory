# Undrd Control — CF CNC Factory

A chat agent over a synthetic CNC factory: ask about OEE, stops, losses, tool wear and probe readings, and have it run a durable shift report. It was built for Cloudflare's AI app assignment and is designed to merge into the Undrd Control product later. Once deployed it lives at `https://demo.undrd.app`. How it was built is in [`PROMPTS.md`](PROMPTS.md).

![The chat UI with the factory panel](docs/screenshot.png)

## The CNC domain in three lines

- CNC machines cut parts with tools that wear.
- An in-machine probe measures each part, and the wear offset is corrected until the tool reaches its wear limit and must be changed.
- OEE = availability x performance x quality: the share of planned time spent making good parts at ideal speed.

The rules the demo computes are in [`docs/DEFINITIONS.md`](docs/DEFINITIONS.md).

## The four assignment requirements

| Requirement             | Where                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LLM                     | Llama 3.3 (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) on Workers AI: the `MODEL` constant in `src/model.ts`; `FactoryAgent.onChatMessage` in `src/agent.ts` (streams the model with intent-routed tools, `src/intent.ts`, `src/tools.ts`, `src/tool-specs.ts`); the `narrative` step of `ShiftReportWorkflow` in `src/workflow.ts`.                                                                                                |
| Workflow / coordination | `ShiftReportWorkflow` in `src/workflow.ts` (six durable steps: `collect-oee`, `wear-trends`, `downtime`, `narrative`, `save-report`, `schedule-follow-up`, plus a `budget` step); timed follow-ups through `this.schedule` in `src/agent.ts` (`userFollowUp`, `reportFollowUp`) and `scheduleEvery` (`sweepIdle`); two Durable Objects, `FactoryAgent` (`src/agent.ts`) and `DemoBudget` (`src/budget.ts`, the daily AI allowance). |
| User input via chat     | The React chat UI in `src/client/*` (`App.tsx`, `components/Chat.tsx`, `ExamplePrompts.tsx`, `FactoryPanel.tsx`, `ReportProgress.tsx`), served by the Worker's static assets; it talks to the agent over a WebSocket with `useAgent` and `useAgentChat` (Agents SDK).                                                                                                                                                               |
| Memory / state          | `AIChatAgent` message history (persisted per session); synced agent state `state.notes` and `state.reports` (`src/state.ts`); Durable Object SQLite tables `classifications` and `reports` in `src/agent.ts`, and the `budget` table in `src/budget.ts`.                                                                                                                                                                            |

## Architecture

```
browser (React, localStorage session name issued by POST /api/session)
   |  HTTPS + WebSocket  /agents/factory-agent/<signed session name>
   v
Worker  src/server.ts + src/routes.ts
   routing, signed session names (src/session-token.ts), Origin allow-list, per-network
   rate limit (CONNECT_RATE), optional passcode gate (src/access.ts)
   |
   v
FactoryAgent Durable Object (one per browser session)  src/agent.ts
   guards -> intent routing -> tools -> pure domain code over the bundled factory JSON
   |            |                                      |
   |            +--> DemoBudget DO ("global")          +--> Workers AI (Llama 3.3)
   |                 25 AI turns per UTC day
   +--> ShiftReportWorkflow  src/workflow.ts
        steps call the agent over RPC and the agent computes; callbacks update the panel
```

## Design notes

- **One agent per browser session.** The client creates a UUID (kept in `localStorage`) and connects to `/agents/factory-agent/<uuid>`; the Worker 404s every other agent path. "Reset demo" starts a new UUID.
- **A static, shared factory.** The synthetic factory is bundled as JSON (`src/data/factory.json`, made by `scripts/generate-factory.ts`). It is a frozen recording of 3-16 Dec 2026, and "now" is Wed 16 Dec 15:00 America/Chicago.
- **Pure domain code.** `src/domain/*` computes every figure. The model never computes one: tools return the numbers and the model only phrases them.
- **Intent routing and a forced first tool.** Llama 3.3 is unreliable with many tools, so `src/intent.ts` offers at most three tools per turn and forces the first one (`FORCE_FIRST_TOOL`), with no tools on the last step.
- **Workflow steps only coordinate.** On the Free plan a step gets 10 ms of CPU, so `ShiftReportWorkflow` never computes: each step calls the agent, which does the work.

## Try it

The eight example prompts (buttons in the UI) and the answer the data should produce:

1. **"Which machine needs a tool change first?"** -> `get_tool_status`. Lathe 2 (cnc-02) T03: 108 parts left (low end 105), about 5.2 running hours, around Wed 16 Dec 20:40 (Late shift). Then Mill 1 (cnc-03) T05: 92 parts, 6.7 h, around Thu 17 Dec 06:11 (past tonight's 22:00 shift end, so the next morning). Then Mill 2 (cnc-04) T02: part-count life, 190 parts, 23.2 h, around Fri 18 Dec 07:42. If a note on cnc-02 exists (prompt 8), it is mentioned.
2. **"What was the OEE for the last shift, and why is it below target?"** -> `get_oee` (previous shift), optionally `list_stops`. Early shift 16 Dec: 77.0% against an 80% target (A 91.2%, P 84.4%, Q 100% assumed); lowest is Mill 1 at 63.8% (a 52-minute alarm and a 25-minute stop, both unclassified); Mill-turn had a 38-minute changeover and only 32% of its run is rated.
3. **"Explain the longest stop in the last shift."** -> `list_stops`, then `explain_stop`. Mill 1, 06:52-07:44, alarm 2051, unclassified; the third occurrence of 2051 in 8 days (84 min in total); suggested reason: CNC alarm. Mill 2's 50 minutes of no data is not a stop.
4. **"Show the six big losses for the last 7 days."** -> `get_losses` (last 7 days). Top of the Pareto as the tool returns it: Unclassified 217 min (9 stops), Tool change 182 (14), Setup / changeover 158 (8), Breakdown 130 (6), then No operator 103 and Waiting for material 85. Unclassified includes the previous shift's 6,900 s; excluded time is 0.
5. **"Is any tool wearing faster than usual?"** -> `get_tool_status`. Mill 1 (cnc-03) T05 is accelerating: acceleration ratio about 2.9 (the flag needs 1.5 or more).
6. **"Were there any out-of-tolerance readings today?"** -> `get_measurements` (today). One reading: Mill-turn 1 T02 at 14:48, +0.026 against +/-0.020, corrected by -0.013; inspect the part.
7. **"Run the shift report for the last shift."** -> `start_shift_report`. Progress shows in the panel; the report message carries the previous shift's figures (77.0% OEE); a follow-up about Lathe 2 T03 arrives 120 s later.
8. **"Remember: Lathe 2 is waiting for CNMG inserts until Friday."** -> `remember_note` (cnc-02). The note appears in the panel and is cited by the first prompt from then on.

Suggested follow-ups (not buttons): "Classify that stop as a CNC alarm" (`classify_stop`) and "Remind me in 2 minutes to check Lathe 2" (`schedule_follow_up`).

## Validated prompts

The eight example prompts were each run 3 times against the live site https://demo.undrd.app with Llama 3.3 only (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`, no fallback model). Each run used a fresh session and was driven by a headless browser clicking the example buttons, over two UTC days (23 and 24 Dec 2026). "Figures match" means the answer's figures equal the "Try it" answer key above. All 24 runs passed.

What failed on the way, and was fixed:

- Workers AI streams each token twice (legacy and OpenAI-style fields); a stream normaliser keeps one copy ([#5](https://github.com/acewf/cf-cnc-factory/pull/5)), and numeric tokens sent as JSON numbers are handled too ([#11](https://github.com/acewf/cf-cnc-factory/pull/11)). In the first validation runs prompts 2, 4 and 6 showed doubled numbers ("7777.00%"); after #11 they were re-run for runs 1 and 2 (marked in the table).
- Llama re-called tools and printed calls as JSON; a step policy and read-only follow-ups reduce that ([#6](https://github.com/acewf/cf-cnc-factory/pull/6), [#7](https://github.com/acewf/cf-cnc-factory/pull/7)).
- Fleet questions narrowed to a machine the model picked; a machine filter guard and code-computed one-line summaries fix that ([#7](https://github.com/acewf/cf-cnc-factory/pull/7), [#8](https://github.com/acewf/cf-cnc-factory/pull/8)).

During the validation window the per-network limits were raised temporarily (the global 25-turn daily cap was unchanged) and restored afterwards.

| #   | Prompt                                                           | Run | Date (UTC)                          | Tool(s) called             | Figures match | Result |
| --- | ---------------------------------------------------------------- | --- | ----------------------------------- | -------------------------- | ------------- | ------ |
| 1   | Which machine needs a tool change first?                         | 1   | 2026-12-23 00:16                    | `get_tool_status`          | Y             | pass   |
| 1   |                                                                  | 2   | 2026-12-23 00:17                    | `get_tool_status`          | Y             | pass   |
| 1   |                                                                  | 3   | 2026-12-24 00:16                    | `get_tool_status`          | Y             | pass   |
| 2   | What was the OEE for the last shift, and why is it below target? | 1   | 2026-12-23 00:25 (re-run after #11) | `get_oee`                  | Y             | pass   |
| 2   |                                                                  | 2   | 2026-12-23 00:28 (re-run after #11) | `get_oee`                  | Y             | pass   |
| 2   |                                                                  | 3   | 2026-12-24 00:16                    | `get_oee`                  | Y             | pass   |
| 3   | Explain the longest stop in the last shift.                      | 1   | 2026-12-23 00:16                    | `list_stops, explain_stop` | Y             | pass   |
| 3   |                                                                  | 2   | 2026-12-23 00:17                    | `list_stops, explain_stop` | Y             | pass   |
| 3   |                                                                  | 3   | 2026-12-24 00:16                    | `list_stops, explain_stop` | Y             | pass   |
| 4   | Show the six big losses for the last 7 days.                     | 1   | 2026-12-23 00:26 (re-run after #11) | `get_losses`               | Y             | pass   |
| 4   |                                                                  | 2   | 2026-12-23 00:28 (re-run after #11) | `get_losses`               | Y             | pass   |
| 4   |                                                                  | 3   | 2026-12-24 00:16                    | `get_losses`               | Y             | pass   |
| 5   | Is any tool wearing faster than usual?                           | 1   | 2026-12-23 00:16                    | `get_tool_status`          | Y             | pass   |
| 5   |                                                                  | 2   | 2026-12-23 00:18                    | `get_tool_status`          | Y             | pass   |
| 5   |                                                                  | 3   | 2026-12-24 00:16                    | `get_tool_status`          | Y             | pass   |
| 6   | Were there any out-of-tolerance readings today?                  | 1   | 2026-12-23 00:28 (re-run after #11) | `get_measurements`         | Y             | pass   |
| 6   |                                                                  | 2   | 2026-12-23 00:28 (re-run after #11) | `get_measurements`         | Y             | pass   |
| 6   |                                                                  | 3   | 2026-12-24 00:16                    | `get_measurements`         | Y             | pass   |
| 7   | Run the shift report for the last shift.                         | 1   | 2026-12-23 00:17                    | `start_shift_report`       | Y             | pass   |
| 7   |                                                                  | 2   | 2026-12-23 00:18                    | `start_shift_report`       | Y             | pass   |
| 7   |                                                                  | 3   | 2026-12-24 00:17                    | `start_shift_report`       | Y             | pass   |
| 8   | Remember: Lathe 2 is waiting for CNMG inserts until Friday.      | 1   | 2026-12-23 00:17                    | `remember_note`            | Y             | pass   |
| 8   |                                                                  | 2   | 2026-12-23 00:18                    | `remember_note`            | Y             | pass   |
| 8   |                                                                  | 3   | 2026-12-24 00:17                    | `remember_note`            | Y             | pass   |

Pass = the intended tool(s) were called, the answer's figures equal the key, and no figure was invented; some answers leave out secondary details (prompt 2's stop detail, prompt 6's time and correction). Prompt 7's scheduled follow-up (about Lathe 2 T03, 120 s after the report) was not exercised by these runs, since each run ended about 10 s after the report arrived; the report itself was checked.

## Demo access

- **Open demo.** No sign-in. The Worker issues each browser its own session name (`POST /api/session`), so chats are private.
- **Signed session names.** A name is `<128-bit id>-<client hash>-</48 hash>-<issue day>-<signature>`, lower-case hex and digits; the signature is an HMAC under `SESSION_SECRET`, checked statelessly before a request reaches a Durable Object, so a name the Worker did not issue (a client-made UUID, `default`) is a 404 and creates nothing. A name older than 2 days (an idle session's life) is refused too, and the browser replaces it. The browser keeps its name in `localStorage`, has it re-checked at each load (a name that no longer verifies is replaced once) and asks for a new one on Reset demo. Each network gets `SESSIONS_PER_DAY` = 10 new sessions per UTC day, an IPv6 /48 `COARSE_SESSIONS_PER_DAY` = 30 across its /64s, and at most `SESSIONS_GLOBAL_PER_DAY` = 500 are issued in all (existing sessions keep working). With `SESSION_SECRET` unset the Worker refuses `/api/session` (503) and every agent route (404).
- **Client hash.** The "client" is the IPv4 address or the IPv6 /64 in `CF-Connecting-IP`. Only a 48-bit keyed hash of it (HMAC under `SESSION_SECRET`) is stored or sent, inside the session name; no address is kept.
- **Origin allow-list.** `ALLOWED_ORIGINS` (`https://demo.undrd.app`) must match the `Origin` of an agent WebSocket upgrade and of `POST /api/session` and `POST /api/access`; a missing `Origin` is refused. Plain GETs and static assets are not checked. Local dev: `.dev.vars` sets `ALLOWED_ORIGINS=http://localhost:*,http://127.0.0.1:*`.
- **WebSocket frames.** Before `@cloudflare/ai-chat` sees a frame, `FactoryAgent` closes the socket on one over 64 KB (1009) or past the session-wide 30 frames a minute (burst 15, 1008; one bucket per session, not per socket), closes the oldest socket (1008) when a fourth connects, drops a chat request while a turn runs (for at most 120 s) or within 3 s of the last one (the client is settled and its history reset to the stored one), answers a turn the cheap guards would refuse (too long, session limit, a local copy of the 6-a-minute rate, and a peek at the daily budget that spends nothing) with the fixed reply as unstored response frames, so a refused turn writes nothing (the guards in `onChatMessage` still decide, and `take` still spends), drops a clear of an empty chat, drops `cf_agent_chat_messages`, `cf_agent_tool_result` and `cf_agent_tool_approval` (the UI sends none), and rewrites a chat request so its history is the server's stored history plus the one new user message, as plain text (`src/frames.ts`).
- **Per-session limits.** At most 6 messages per 60 s (`CHAT_RATE`, keyed on the client hash, so extra sessions do not add to it), 20 answered chat turns per session (`SESSION_TURN_LIMIT`), counted on the server (clearing the chat does not reset it) and 1000 characters per message.
- **Per-network limit.** 30 requests per 60 s on every `/api/*` and `/agents/*` route, HTTP and WebSocket upgrades (`CONNECT_RATE`, keyed on the client network).
- **Daily cap.** The `DemoBudget` Durable Object allows `DAILY_CHAT_TURNS` = 25 AI turns per UTC day on Workers Free, of which one client may use `CLIENT_DAILY_TURNS` = 6 and one IPv6 /48 `COARSE_DAILY_TURNS` = 12. Report narratives count too, and the account's other Workers AI use shares the same allocation. Past the cap the chat says the allowance is used up and resets at 00:00 UTC, and reports use a template narrative.
- **Short-lived sessions.** A session that has not answered one turn within an hour is deleted; an idle one after 2 days.
- **Headers.** Static assets (`public/_headers`) and every `/api/*` answer carry `Content-Security-Policy` (`default-src 'self'`, scripts `'self' 'wasm-unsafe-eval'`, no framing, no plugins, `connect-src 'self'`, which covers the page's own `wss:` socket), `X-Content-Type-Options`, `Referrer-Policy`, `Strict-Transport-Security` and `Permissions-Policy` (`src/security-headers.ts`; a test keeps the two lists equal). The model's markdown renders no images, so a reply cannot make the browser fetch an address. An agent error is never sent with a stack trace by this Worker (a 500 from the agent is a plain "Internal error").
- **Passcode gate (off by default).** To turn it on, run `openssl rand -base64 18`, then `npx wrangler secret put DEMO_PASSCODE` and paste it; the UI then asks for it once. The cookie is `__Host-cnc_access=<expiry>.<HMAC under SESSION_SECRET of a passcode-derived version and the expiry>`: HttpOnly, Secure, SameSite=Strict, valid 24 hours, so changing the passcode (or `SESSION_SECRET`) signs everyone out; deleting the passcode turns the gate off. The gate needs `SESSION_SECRET`. Never commit either. `.dev.vars.example` lists the local variables.

## Known limitations

- **Free-plan budget.** 25 AI turns a day, shared by chat, report narratives and any other Workers AI use on the account (local dev with the remote AI binding included). On a busy day a reviewer will see the "allowance used up" reply.
- **Llama 3.3 tool calling.** The model can print a tool call as text, pick the wrong tool or answer without one. Intent routing and the forced first tool reduce this; all eight example prompts passed 3 runs each on the live site (see the [validated-prompts table](#validated-prompts)), but other wordings are not validated.
- **Frozen clock.** The data is a recording and "now" never moves.
- **Limits are per network.** One IPv4 address or IPv6 /64 gets 10 new sessions and 6 AI turns a day (an IPv6 /48 gets 30 and 12 across its /64s), and all clients share the 25-turn global cap and 500 new sessions a day. Several people behind one address share their network's allowance.
- **Cloudflare's own script.** Cloudflare may inject an inline `/cdn-cgi/challenge-platform` script into pages; the Content-Security-Policy blocks it (no inline script is allowed). The app does not use it. Turn off Cloudflare JavaScript Detections for this host to avoid the console error the blocked script causes.
- **Dependency advisory.** `npm audit` reports an advisory in the MCP SDK that `agents` depends on; the demo configures no MCP server, so it is unreachable. Turn on Dependabot alerts when the repository is public.
- **Safari and `connect-src 'self'`.** The policy relies on `'self'` covering the same-origin WebSocket (CSP level 3). It was checked in Firefox; a browser that does not implement that would need `wss://demo.undrd.app` added.
- **Rate-limit bindings on Free.** Whether the `ratelimits` bindings are available on the Free plan is not documented; the code fails open (no limit) when a binding is missing.

## Synthetic data

All machines, codes and figures are synthetic, generated by the seeded script `scripts/generate-factory.ts` (`npm run gen`). There is no real plant, person or customer data. Definitions follow Undrd Control's; see `docs/DEFINITIONS.md`.

## Local development

Node 22 (`.nvmrc`).

```
npm ci
npm test               # unit tests
npm run test:workers   # real Workflow and Agent in Miniflare, no login
npm run smoke          # builds, runs the Worker under wrangler dev and probes it, no login
npm run gen            # regenerate the factory data
npm run check          # prettier, eslint, tsc
cp .dev.vars.example .dev.vars   # then set SESSION_SECRET to any non-empty string
npx wrangler login     # needed once for npm run dev
npm run dev
```

`npm run dev` needs a login because Workers AI is a remote binding (`wrangler.jsonc`).

## Deploy (owner steps)

1. `npm ci`, then `npx wrangler login`, then `npx wrangler whoami`, and note the account.
2. In that account's dashboard confirm: `undrd.app` is an active zone **in this same account**; no DNS record exists for `demo.undrd.app` (delete any CNAME or A record there); no Cloudflare Access application covers `demo.undrd.app` or `*.undrd.app`. Then add **one** WAF rate-limiting rule (Security > WAF > Rate limiting rules; [Cloudflare docs](https://developers.cloudflare.com/waf/rate-limiting-rules/)). It runs before the Worker, and the Worker's own `CONNECT_RATE` stays as the second layer. What the expression may say depends on the zone's plan:
   - **Pro or higher:** scope it to the host: `(http.host eq "demo.undrd.app" and (starts_with(http.request.uri.path, "/api/") or starts_with(http.request.uri.path, "/agents/")))`, characteristic IP, 20 requests per 10 seconds, action Block for 10 seconds.
   - **Free:** the docs' availability table lets a rule expression use only the **Path** and **Verified Bot** fields (`http.host` needs Pro or higher), with one rule, IP only, and 10 s periods. So match only a path the production product never serves: `starts_with(http.request.uri.path, "/agents/factory-agent/")`, characteristic IP, 20 requests per 10 seconds, Block for 10 seconds. The docs do not say which operators and functions Free accepts; if the expression builder refuses `starts_with`, use `http.request.uri.path wildcard "/agents/factory-agent/*"` or `http.request.uri.path contains "/agents/factory-agent/"`, whichever it accepts. This rule covers the agent connections (the WebSocket and its HTTP routes) but not `/api/*`; those stay limited by the Worker's `CONNECT_RATE`.
   - **Never add a path-only `/api/*` rule on this zone** (Free or not): the production dashboard on the same zone serves `/api/proxy/*` and `/api/session`, and the rule would block it.
3. Required: generate a session secret with `openssl rand -base64 32` and set it with `npx wrangler secret put SESSION_SECRET`. Without it the Worker refuses every agent route. Rotating it signs everyone out: every session name and passcode cookie stops verifying, and browsers get new sessions on their next load (their old chats are not reachable). Optional: `npx wrangler secret put DEMO_PASSCODE` (gate on).
4. `npm run deploy`. Wrangler creates the Worker, the Durable Objects, the Workflow, and the custom domain with its DNS record and certificate. `workers_dev` is off, so there is no `*.workers.dev` URL.
5. If the deploy fails:
   - **Zone "not owned":** the zone is in another account. Log in to that account and deploy from it, or temporarily remove `routes` and set `workers_dev: true` (the URL becomes `cf-cnc-factory.<subdomain>.workers.dev`).
   - **409:** a DNS record or another Worker holds the hostname. Remove it.
   - **`ratelimits` rejected on Free:** delete the `ratelimits` block in `wrangler.jsonc`. The code fails open.
6. Open `https://demo.undrd.app`, check the chat connects (WebSocket), then run the validation above on days other than the publishing day and fill in the table.
7. Review `docs/DEFINITIONS.md` and `PROMPTS.md`, make the repo public, and submit the repo URL.

**No browser on the machine.** `wrangler login` can be replaced by two environment variables, set in the shell and never committed:

```
export CLOUDFLARE_API_TOKEN=...   # an API token, see below
export CLOUDFLARE_ACCOUNT_ID=...  # from npx wrangler whoami or the dashboard
```

Both variables are described in [Wrangler system environment variables](https://developers.cloudflare.com/workers/wrangler/system-environment-variables/). Create the token in the dashboard (My Profile > API Tokens). The minimum is Account: **Workers Scripts Edit** (the API reference calls it "Workers Scripts Write"), with `CLOUDFLARE_ACCOUNT_ID` set. It covers the script upload with its Durable Object migration and bindings, the Workflow registration and the custom domain, for which Cloudflare creates the DNS record and certificate itself. **Use the narrowest token you can:** set a short expiry that ends when the deploy window closes, restrict it with Client IP Address Filtering to the build machine's egress IP, keep it in a `chmod 600` file outside the repository (read into the shell, never typed into a command line or committed), and revoke it after the deploy. Where a browser exists, prefer `wrangler login`. To keep a leaked token away from the production zone, deploy from a separate Cloudflare account that holds only a delegated subdomain. Add Account: **Workers AI Read** only for local dev, if you also run `npm run dev` with the token, because that uses the remote AI binding. Zone permissions are not required per Cloudflare's API reference; add Zone: Workers Routes Edit, Zone Read and DNS Write only if a deploy is refused. Permission names: [API token permissions](https://developers.cloudflare.com/fundamentals/api/reference/permissions/); custom domains: [Workers custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/).

## License

All rights reserved, shared for review: see `LICENSE`. The agents-starter MIT notice is in `NOTICE`.

## AI disclosure

Built with AI-assisted coding (Claude Code). Every owner prompt, and a summary of every sub-agent prompt, is in [`PROMPTS.md`](PROMPTS.md). Commits are the owner's.
