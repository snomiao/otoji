# Optional DeepSeek proofreading Worker

This is a separate, private Worker for one operator. The dashboard supplies a short transcript, optional page terms and recent turns for that page. The Worker holds no conversation state between requests. Local recognition works without this service.

## Cost and privacy

The [DeepSeek V4.1 Flash model](https://developers.cloudflare.com/workers-ai/models/deepseek-v4.1-flash-1017/) requires Workers Paid or prepaid AI Gateway credits. The Worker calls Cloudflare through its [Workers AI binding](https://developers.cloudflare.com/workers-ai/configuration/bindings/). Even a local `wrangler dev` session can run paid, remote inference. The offline tests below use mocks.

Only enable proofreading on a dashboard origin you trust. Its scripts can access your service token. Use a dedicated origin if other applications or untrusted users can publish scripts there. The caller must exclude private fields, secrets, URLs, manual dictionaries and unrelated page content **before** making the request. Names and prior speech may identify a person. Keep proofreading off for sensitive material.

The Worker forwards only the three validated JSON fields to the model. It has no storage bindings or logging calls. The configuration disables Workers observability, and responses use `Cache-Control: no-store`. Review your own request logging and [Cloudflare's data usage policy](https://developers.cloudflare.com/workers-ai/platform/data-usage/) before use. Proofreading can change meaning. Treat suggestions as untrusted plain text and review them before sending.

## Configure a private endpoint

1. Choose a unique Worker name and a rate limit namespace unused by your account in `wrangler.toml`. The default permits the microphone dashboard at `https://otoji.org`. Replace `ALLOWED_ORIGINS` with comma-separated, exact dashboard origins as needed. For example, `http://127.0.0.1:17860,http://127.0.0.1:17861` allows two local ports. Use HTTPS outside loopback. Omit paths, trailing slashes and wildcards. The websites receiving dictation do not need access.
2. Generate a dedicated, random service token with a password manager. Use 32–128 characters from `A–Z`, `a–z`, `0–9`, `_` and `-`. A 32-byte random value encoded as unpadded base64url works. Never give the dashboard a Cloudflare account credential.
3. Use a current Wrangler CLI and authenticate for the intended account. Follow [Cloudflare's secret deployment instructions](https://developers.cloudflare.com/workers/configuration/secrets/#upload-secrets-alongside-code) to supply the required `POLISH_TOKEN` secret. For a first deployment, put just `POLISH_TOKEN=your-random-service-token` with the generated value in a private file outside the repository. From this directory, run `npx wrangler@latest deploy --secrets-file /secure/path/worker.env`. This publishes the Worker and enables paid inference for authorized requests. Keep the file private. To rotate the token later, run `npx wrangler@latest secret put POLISH_TOKEN` and enter the new value when prompted.
4. Enter the resulting HTTPS endpoint ending in `/polish` and the same private token on the microphone dashboard. Enable proofreading only when you intend to send text to the service.

The bearer token authorizes requests. An origin allowlist limits browser access, and non-browser clients can set an arbitrary Origin header. The [rate limit binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) permits roughly 30 model requests per minute per Cloudflare location. Counters update asynchronously. Costs may exceed what this rate suggests, especially across locations. Rotate any exposed token immediately.

## Request and response

Send `POST /polish` with `Content-Type: application/json`, `Authorization: Bearer <service-token>` and an allowed `Origin`. The endpoint accepts only the following fields. Use empty arrays when no context or history is available.

```json
{
  "text": "open oto ji",
  "context": ["Otoji"],
  "history": [{"user": "start dictation", "assistant": "Start dictation."}]
}
```

| Field | Limit |
| --- | --- |
| UTF-8 JSON body | 32 KiB |
| Current sentence and each previous user sentence | 512 Unicode code points each |
| Page terms | 16 short terms, 32 code points each |
| History from this page | Last 6 user and assistant pairs in chronological order |
| Each prior assistant sentence and the returned edit | 768 code points each |

The model receives one quoted JSON payload and fixed proofreading instructions. Calls disable reasoning and request a single JSON object. The Worker returns a validated edit such as `{"text":"Open Otoji."}`. Unusually long edits, incomplete generations and unexpected model output fail closed. Keep the local transcript on any failure. A `429` carries a retry interval. Errors include a numeric status without input, provider messages or stack traces.

## Prefix caching

Clients may send `X-Session-Affinity` with a fresh, cryptographically random 16-byte value encoded as 32 lowercase hexadecimal characters. Reuse the value only within one page's proofreading conversation. Rotate it for a different page or session. Keep it separate from credentials, page identifiers and transcript content. The Worker forwards it in the AI binding's routing headers and excludes it from the prompt. Requests without this header remain supported.

The prompt starts with fixed instructions, followed by a JSON object containing history, page terms and finally the current sentence. [Workers AI prefix caching](https://developers.cloudflare.com/workers-ai/features/prompt-caching/) can reuse matching input tokens on supported models. Routing affinity increases the chance of reuse. A first request, short input, a different model instance or a change to early history can prevent a hit. There is no guaranteed hit rate. The endpoint does not cache completed edits.

When Cloudflare reports valid counters, a response can include `{"text":"Open Otoji.","usage":{"promptTokens":200,"cachedTokens":128}}`. The total prompt count includes cached input tokens. The Worker reads [the documented cached token count](https://developers.cloudflare.com/ai-gateway/features/prompt-caching/#workers-ai-models) first and accepts `prompt_cache_hit_tokens` as a fallback. An explicit zero means zero cached tokens. Missing or inconsistent counters leave `usage` absent.

## Test offline

Run from `tab-dictation/` with Node.js 22 or newer.

```sh
node --test worker/index.test.mjs
```

The tests use a randomly generated in-memory token, a fake rate limiter and a fake Workers AI binding. They require no network connection or Cloudflare account.
