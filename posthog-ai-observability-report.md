# PostHog AI Observability report

> ⚠️ **Needs your attention**
>
> - **The Blood changes have not been compiled or tested.** `blood` could not be run here. Run `blood check && blood test` in `server-blood/` before you build a release.
> - Set `FW_POSTHOG_PROJECT_TOKEN` and `FW_POSTHOG_HOST` in `/etc/federwerk/env` on the LXC and in the Appwrite Function's variables. A local `.env` has them; I did not check either deployment.
> - Prompts and replies are sent to PostHog on several paths. `datenschutz.html` and the chat consent texts should say so before release.
> - No event has been confirmed in PostHog yet.

LLM calls are captured manually as `$ai_generation` events, because the app uses no vendor LLM SDK.

## What is covered

| Runtime | Call | Prompts and replies | Tokens |
|---|---|---|---|
| Node server | Notes chat (`/api/ai/chat`) | yes | if the backend streams usage |
| Node server | ChatGPT-plan chat | yes | yes |
| Node server | `askTutor`, `generateCards` | yes | yes |
| Browser | Home chat via OpenRouter | yes | yes |
| Appwrite Function (new in this run) | `askTutor`, `generateCards` | yes | yes |
| Blood server (new in this run) | Notes chat | **no** | **no** |
| Blood server (new in this run) | ChatGPT-plan chat | replies only | yes |
| Blood server (new in this run) | `ask_tutor`, `generate_cards` | yes | yes |

The Node server and browser rows come from an earlier run.

## Changes in this run

- **Appwrite:** new `mcp/llm-analytics.js`, wired into `mcp/index.js`. It adds no dependency. It waits up to 2 seconds for the send, so a slow PostHog can delay a tool call by that much.
- **Blood:** new `server-blood/src/llm_analytics.blood`, with changes to `aichat.blood`, `chatgpt.blood`, `mcp_llm.blood` and `mcp.blood`.
  - Events are sent through the existing non-blocking transfer mechanism, without waiting for the reply.
  - Each send uses one of the 256 shared stream slots for up to 5 seconds.
  - The internal stream tag now has four fields instead of three.

## Limits of the Blood server

- **Notes chat:** the reply passes through the C layer unread, and the prompt is gone by the time the call ends. Events carry model, latency, status, errors, session and user only. Adding content and tokens would need changes to `native/fw_native.c`.
- **ChatGPT-plan chat:** a request the client abandons is not recorded.

## Verify

1. Run `blood check && blood test`, then deploy.
2. Log in, open the notes AI chat and send two messages.
3. In PostHog, open **AI Observability > Traces**. Expect one trace per message, both in one session, under your user.
4. Run a tutor request over MCP and check that its input, output and tokens appear.

No tests or builds were run. The project's test scripts are not permitted in this environment, so also run `npm test` and `npm run test:mcp`.

## Privacy mode

Content capture is on wherever the table says so. This includes note context, document text used by the tutor and HTML source from the web editor. These are manual events, so there is no SDK privacy switch. To stop sending content, remove `$ai_input` and `$ai_output_choices` in:

- `server/llm-analytics.js`
- `js/home-chat.js`
- `mcp/llm-analytics.js`
- `server-blood/src/llm_analytics.blood` (written there as `$$ai_input` and `$$ai_output_choices`)

Do this before real users if that content must not be stored in PostHog, which is likely for school use. It does not delete events already stored. See the [privacy mode docs](https://posthog.com/docs/ai-observability/privacy-mode).
