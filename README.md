# Cache TTL

An OpenCode Desktop GUI plugin that shows the active session model's prompt-cache TTL — or its warming countdown — in the session header.

## What it shows

- **Warming active:** `Warming 17m left` (compact: `Warm 17m`), counting down the remaining warming window.
- **Warming configured but idle/expired:** `Warming idle`.
- **Warming off:** `Cache TTL 5m` when a TTL is configured or has a known provider default (Anthropic/Bedrock style), otherwise `Cache TTL default`.

Hovering the badge shows:

- model and provider
- warming window and ping interval, or TTL source (configured / provider default)
- estimated cache expiry from the last request when the TTL is known
- last-step cache read/write tokens
- age of the last request
- config paths for setting the TTL

## Install

Copy this folder to your OpenCode config's `plugins` directory, for example:

```text
<config>/plugins/cache-ttl/
  plugin.toml
  init.js
```

Then enable the **Cache TTL** plugin in OpenCode Desktop under **Settings › Extensions › Plugins** (Desktop may ask you to approve it on first load).

Requires OpenCode plugin contract `1.22` (Desktop 2.6.x).

## Configuration

Set a prompt-cache TTL on a provider or model (a model setting overrides the provider):

```jsonc
{
  "providers": {
    "anthropic": {
      "settings": { "cache": { "ttl": "1h" } },
      "models": {
        "claude-haiku-5-5": {
          "settings": { "cache": { "ttl": "5m" } }
        }
      }
    }
  }
}
```

Or enable session warming:

```jsonc
{
  "warming": {
    "duration": "20 minutes"
  },
  "providers": {
    "opencode-go": {
      "settings": { "cache": { "warming": true } }
    }
  }
}
```

Warming sends keep-alive requests at 90% of a configured `cache.ttl`, or every 4 minutes when no TTL is set. It stops after `duration` from the latest normal request (default 30 minutes); a new normal request resets the window. The badge's countdown is based on the session's last request timestamp.

`settings.cache.ttl` is sent to the provider as given.

### OpenCode Go: `ttl` config is invalid

Do **not** set `settings.cache.ttl` on `opencode-go` for OpenAI-style models. OpenCode translates a non-`24h` `ttl` into OpenAI Responses `prompt_cache_options.ttl`, but OpenCode Go's portable routing is not a native Responses target and rejects the request with:

```text
invalid_request_error: prompt_cache_options: requires a native Responses target; portable routing requires the full conversation in input
```

Use `providers.opencode-go.settings.cache.warming: true` (without `ttl`) instead; the badge then shows the warming countdown. A `ttl` on Anthropic-style routes (where it becomes `cache_control.ttl`) is fine.

## How it works

The plugin registers a `session.header` slot and reads only server data:

- `Sessions.Get(sessionId)` for the session model, usage, and last request timestamp
- `GET /api/model` for the model catalog
- `GET /api/config` for the layered config documents

It refreshes on provider/model/config/location server events and ticks every 20 seconds to keep countdowns and expiry estimates current. No capabilities are declared.
