const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const UNIT_MS = {
  ms: 1,
  millis: 1,
  millisecond: 1,
  milliseconds: 1,
  s: 1000,
  sec: 1000,
  secs: 1000,
  second: 1000,
  seconds: 1000,
  m: 60000,
  min: 60000,
  mins: 60000,
  minute: 60000,
  minutes: 60000,
  h: 3600000,
  hr: 3600000,
  hrs: 3600000,
  hour: 3600000,
  hours: 3600000,
  d: 86400000,
  day: 86400000,
  days: 86400000,
  w: 604800000,
  week: 604800000,
  weeks: 604800000,
};
const SPAN = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-zA-Z]+)$/;
const COMPACT = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(ms|s|m|h|d)$/;
const TICK_SECONDS = 20;

function parseSpanMs(value) {
  if (typeof value !== "string") return null;
  const match = SPAN.exec(value.trim());
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = UNIT_MS[match[2].toLowerCase()];
  if (!Number.isFinite(amount) || amount <= 0 || !unit) return null;
  return amount * unit;
}

function parseDuration(value) {
  const ms = parseSpanMs(value);
  if (ms === null) return null;
  const raw = String(value).trim();
  return { ms, text: COMPACT.test(raw) ? raw : fmtSpan(ms) };
}

function fmtSpan(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return seconds + "s";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + "m";
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  if (hours < 24) return restMinutes ? hours + "h " + restMinutes + "m" : hours + "h";
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? days + "d " + restHours + "h" : days + "d";
}

function fmtSpanExact(ms) {
  let seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return seconds + "s";
  const days = Math.floor(seconds / 86400);
  seconds %= 86400;
  const hours = Math.floor(seconds / 3600);
  seconds %= 3600;
  const minutes = Math.floor(seconds / 60);
  seconds %= 60;
  const parts = [];
  if (days) parts.push(days + "d");
  if (hours) parts.push(hours + "h");
  if (minutes) parts.push(minutes + "m");
  if (seconds) parts.push(seconds + "s");
  return parts.join(" ");
}

function fmtAge(ms) {
  if (ms < 10000) return "just now";
  return fmtSpan(ms) + " ago";
}

function fmtTokens(count) {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count < 1000) return String(Math.round(count));
  if (count < 1000000) return (count / 1000).toFixed(count < 100000 ? 1 : 0) + "k";
  return (count / 1000000).toFixed(1) + "M";
}

function findModel(models, session) {
  if (!Array.isArray(models) || !session.providerId || !session.modelId) return null;
  for (const model of models) {
    if (model && model.providerID === session.providerId && model.id === session.modelId) return model;
  }
  return null;
}

// settings.cache.ttl from a config object, when present.
function cacheTtl(container) {
  const cache = container && container.settings && container.settings.cache;
  if (cache && typeof cache === "object" && typeof cache.ttl === "string") return cache.ttl;
  return null;
}

// Resolve the TTL the way OpenCode layers config: provider settings, then model
// settings, across the config documents from lowest to highest priority.
function configuredTtl(config, session) {
  const docs = Array.isArray(config) ? config : [];
  let providerTtl = null;
  let modelTtl = null;
  for (const entry of docs) {
    if (!entry || entry.type !== "document" || !entry.info) continue;
    const providers = entry.info.providers;
    const provider = providers && providers[session.providerId];
    if (!provider) continue;
    const fromProvider = cacheTtl(provider);
    if (fromProvider) providerTtl = fromProvider;
    const models = provider.models;
    const model = models && models[session.modelId];
    if (!model) continue;
    const fromModel = cacheTtl(model);
    if (fromModel) modelTtl = fromModel;
  }
  return modelTtl || providerTtl;
}

function makeTtl(raw, configured, manual) {
  if (!raw) return null;
  const parsed = parseDuration(raw);
  return {
    ms: parsed ? parsed.ms : null,
    text: parsed ? parsed.text : String(raw),
    configured,
    known: parsed !== null,
    manual: manual === true,
  };
}

function sessionKey(session) {
  return session.providerId + "/" + session.modelId;
}

// Manual TTL override for a provider/model, from the persisted store.
function readManualTtl(map, session) {
  if (!map || typeof map !== "object" || Array.isArray(map)) return null;
  const raw = map[sessionKey(session)];
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

// Cache lifetime the provider applies when OpenCode sends no cache.ttl. Only
// APIs with a fixed documented default can be shown as a time; others are
// provider-managed and not exposed by OpenCode.
function providerDefault(model) {
  if (!model) return null;
  const pkg = typeof model.package === "string" ? model.package : "";
  const cacheFormat = model.compatibility && model.compatibility.cacheFormat;
  if (/anthropic/i.test(pkg) || cacheFormat === "anthropic") {
    return { ms: 5 * 60000, text: "5m", configured: false, known: true };
  }
  if (/bedrock/i.test(pkg)) {
    return { ms: 5 * 60000, text: "5m", configured: false, known: true };
  }
  return null;
}

// Why a model without cache.ttl has no exact default time.
function defaultHint(model) {
  const pkg = model && typeof model.package === "string" ? model.package : "";
  if (/openai/i.test(pkg)) {
    return "OpenAI-style API: the upstream provider decides retention, and it is not a fixed TTL (OpenAI's own API varies by model and organization).";
  }
  if (/google|gemini/i.test(pkg)) {
    return "Gemini implicit caching: provider-managed and best-effort, up to 24h.";
  }
  return "The upstream provider decides how long cached prefixes stay.";
}

// Prompt-cache lifetime: configured TTL (provider or model), else the
// effective value from the model catalog, else a manual override (display only,
// used when no explicit cache.ttl is configured), else a known provider default.
function resolveTtl(model, config, session, manualRaw) {
  const fromConfig = makeTtl(configuredTtl(config, session), true);
  if (fromConfig) return fromConfig;

  const cache = model && model.settings && model.settings.cache;
  if (cache && typeof cache === "object" && cache.ttl !== undefined && cache.ttl !== null) {
    const fromCatalog = makeTtl(String(cache.ttl), true);
    if (fromCatalog) return fromCatalog;
  }

  const fromManual = makeTtl(manualRaw, false, true);
  if (fromManual) return fromManual;

  return providerDefault(model);
}

// settings.cache.warming from a provider or model entry, when present.
function cacheWarming(container) {
  const cache = container && container.settings && container.settings.cache;
  if (cache && typeof cache === "object" && cache.warming !== undefined) return cache.warming;
  return undefined;
}

function decodeWarming(value) {
  if (typeof value === "boolean") return value;
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  return undefined;
}

// Top-level `warming`: the highest-priority config document that sets it.
function topLevelWarming(config) {
  const docs = Array.isArray(config) ? config : [];
  let value;
  for (const entry of docs) {
    if (!entry || entry.type !== "document" || !entry.info) continue;
    if (entry.info.warming === undefined) continue;
    const decoded = decodeWarming(entry.info.warming);
    if (decoded !== undefined) value = decoded;
  }
  return value;
}

// Provider/model `settings.cache.warming`; a model setting overrides its provider.
function localWarming(config, session, model) {
  const docs = Array.isArray(config) ? config : [];
  let providerValue;
  let modelValue;
  for (const entry of docs) {
    if (!entry || entry.type !== "document" || !entry.info) continue;
    const providers = entry.info.providers;
    const provider = providers && providers[session.providerId];
    if (!provider) continue;
    const fromProvider = cacheWarming(provider);
    if (fromProvider !== undefined) {
      const decoded = decodeWarming(fromProvider);
      if (decoded !== undefined) providerValue = decoded;
    }
    const models = provider.models;
    const modelEntry = models && models[session.modelId];
    if (!modelEntry) continue;
    const fromModel = cacheWarming(modelEntry);
    if (fromModel !== undefined) {
      const decoded = decodeWarming(fromModel);
      if (decoded !== undefined) modelValue = decoded;
    }
  }
  if (modelValue !== undefined) return modelValue;
  if (providerValue !== undefined) return providerValue;
  return decodeWarming(cacheWarming(model));
}

// Effective warming timing, matching OpenCode's warming plugin: provider/model
// cache.warming overrides top-level warming; `auto` pings at 90% of a configured
// TTL, or every 4 minutes with none. Returns null when warming is off or would
// not run (invalid timing, or the cache outlives the window).
function resolveWarming(config, session, model, ttl) {
  const globalValue = topLevelWarming(config);
  const localValue = localWarming(config, session, model);
  const enabled = localValue !== undefined ? Boolean(localValue) : Boolean(globalValue);
  if (!enabled) return null;

  let intervalValue = "auto";
  let durationValue = 30 * 60000;
  const apply = (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    if (value.interval !== undefined) intervalValue = value.interval;
    if (value.duration !== undefined) durationValue = value.duration;
  };
  apply(globalValue);
  apply(localValue);

  const durationMs = typeof durationValue === "number" ? durationValue : parseSpanMs(durationValue);
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs <= 0) return null;

  const explicitTtlMs = ttl && ttl.configured && ttl.known ? ttl.ms : null;
  const auto = intervalValue === "auto" || intervalValue === undefined;
  let intervalMs;
  if (auto) {
    intervalMs = explicitTtlMs !== null ? explicitTtlMs * 0.9 : 4 * 60000;
  } else {
    intervalMs = typeof intervalValue === "number" ? intervalValue : parseSpanMs(intervalValue);
  }
  if (intervalMs === null || !Number.isFinite(intervalMs) || intervalMs <= 0) return null;

  // Matches the warming plugin's CacheOutlivesWindow decision.
  if (auto && (explicitTtlMs !== null ? explicitTtlMs : intervalMs) >= durationMs) return null;
  if (intervalMs >= durationMs) return null;

  return { intervalMs, durationMs, auto };
}

module.exports = plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server");
  const Sessions = ctx.GetService("Sessions");
  const Store = ctx.GetService("Store");
  const Dialog = ctx.GetService("Dialog");

  // Refetch the model catalog and config when providers/models/config reload.
  const reload = ctx.CreateSignal();
  const refresh = () => reload.Fire();

  // Display-only TTL per provider/model, saved by the user through the badge.
  const manualTtl = Store.Value("manual-ttl", {});
  manualTtl.Changed.Connect(refresh);

  function writeManualTtl(session, value) {
    const current = manualTtl.Get();
    const next = {};
    if (current && typeof current === "object" && !Array.isArray(current)) {
      for (const key of Object.keys(current)) next[key] = current[key];
    }
    const key = sessionKey(session);
    if (value) next[key] = value;
    else delete next[key];
    manualTtl.Set(next);
  }

  async function editManualTtl(session) {
    const label = `${session.providerId} / ${session.modelId}`;
    let initial = readManualTtl(manualTtl.Get(), session) || "";
    while (true) {
      const answer = await Dialog.PromptAsync({
        title: "Manual cache TTL",
        body:
          `Display-only TTL for ${label}. It is not sent to the provider; it only affects the badge and expiry estimate. ` +
          "Use a duration like 30m or 1h. Leave empty to reset to the default.",
        initial,
        placeholder: "30m",
        confirmLabel: "Save",
        cancelLabel: "Cancel",
      });
      if (answer === null || answer === undefined) return;
      const text = String(answer).trim();
      if (!text) {
        writeManualTtl(session, null);
        return;
      }
      if (parseSpanMs(text) === null) {
        await Dialog.AlertAsync({
          title: "Invalid TTL",
          body: `"${text}" is not a positive duration. Try 30m, 1h, or 90 minutes.`,
        });
        initial = text;
        continue;
      }
      writeManualTtl(session, text);
      return;
    }
  }

  Server.OnEvent("provider.").Connect(refresh);
  Server.OnEvent("model.").Connect(refresh);
  Server.OnEvent("models-dev.").Connect(refresh);
  Server.OnEvent("location.").Connect(refresh);
  Server.OnEvent("config.").Connect(refresh);
  Server.Connected.Connect(refresh);

  // Repaint so relative ages and the expiry estimate stay current.
  const tick = ctx.CreateSignal();
  let running = true;
  ctx.Disposing.Connect(() => {
    running = false;
  });
  task.spawn(async () => {
    while (running) {
      await task.wait(TICK_SECONDS);
      if (!running) break;
      tick.Fire();
    }
  });

  ctx.AddSlot({
    id: "cache-ttl",
    at: "session.header",
    order: 0,
    render(view, props) {
      const sessionId = props.sessionId;
      if (!sessionId || !Server.IsLive()) return null;
      const session = Sessions.Get(sessionId);
      if (!session || !session.providerId || !session.modelId) return null;

      const version = `cache-ttl:${reload.Version()}:${session.serverId || ""}:${session.providerId}:${session.modelId}`;
      const catalogRes = Server.Resource("/api/model", version);
      const configRes = Server.Resource("/api/config", version);
      const catalog = catalogRes.json;
      const models = catalog && Array.isArray(catalog.data) ? catalog.data : null;
      const config = configRes.json;
      const usage = session.usage;
      const usageCreated = session.usageCreated;
      const compact = props.compact === true;
      const manualRaw = readManualTtl(manualTtl.Get(), session);
      const memoVersion = [
        "cache-ttl",
        session.version,
        session.providerId,
        session.modelId,
        usageCreated === undefined ? "" : String(usageCreated),
        usage ? `${usage.cacheRead}:${usage.cacheWrite}` : "",
        manualRaw || "",
        compact ? "compact" : "full",
        String(catalogRes.generation),
        String(configRes.generation),
        String(tick.Version()),
      ].join("|");

      return view.Memo("cache-ttl-badge", memoVersion, () => {
        const model = findModel(models, session);
        const ttl = resolveTtl(model, config, session, manualRaw);
        const canSetManual = !ttl || !ttl.configured;
        const warming = resolveWarming(config, session, model, ttl);
        const now = Date.now();
        const warmingRemaining =
          warming && usageCreated !== undefined ? usageCreated + warming.durationMs - now : null;
        const warmingActive = Boolean(warming) && warmingRemaining !== null && warmingRemaining > 0;
        const ttlRemaining =
          ttl && ttl.known && ttl.ms && usageCreated !== undefined ? usageCreated + ttl.ms - now : null;
        const ttlActive = ttlRemaining !== null && ttlRemaining > 0;

        let label;
        if (warming) {
          if (warmingActive) {
            const remainingText = fmtSpan(warmingRemaining);
            label = compact ? "Warm " + remainingText : "Warming " + remainingText + " left";
          } else {
            label = compact ? "Warm idle" : "Warming idle";
          }
        } else if (ttlRemaining !== null) {
          if (ttlActive) {
            const remainingText = fmtSpan(ttlRemaining);
            label = compact ? "TTL " + remainingText : "Cache TTL " + remainingText + " left";
          } else {
            label = compact ? "Expired" : "Cache expired";
          }
        } else {
          const shortText = ttl && ttl.text ? ttl.text : "default";
          label = compact ? "TTL " + shortText : "Cache TTL " + shortText;
        }
        const variant = warmingActive || ttlActive ? "subtle" : "neutral";

        // Native `help` tooltips are what Desktop's own controls use; they take
        // plain text with newlines for lines.
        const lines = [];
        if (model) {
          const modelName = model.name || model.id || session.modelId;
          lines.push(`Prompt cache: ${modelName} (${session.providerId})`);
        } else if (models) {
          lines.push(`Prompt cache: ${session.modelId} (${session.providerId})`);
        } else {
          lines.push("Prompt cache");
        }

        if (warming) {
          lines.push(
            `Warming ${fmtSpanExact(warming.durationMs)} window, ping every ${fmtSpanExact(warming.intervalMs)} (${warming.auto ? "auto" : "configured"})`,
          );
          if (usageCreated === undefined) {
            lines.push("Warming starts after the next normal request.");
          } else if (warmingRemaining > 0) {
            lines.push(`Warming window ends in ~${fmtSpanExact(warmingRemaining)} (resets on the next request)`);
          } else {
            lines.push(`Warming window ended ~${fmtSpanExact(-warmingRemaining)} ago (resumes on the next request)`);
          }
        }

        if (ttl && ttl.text) {
          lines.push(
            ttl.configured
              ? `Cache TTL ${ttl.text} (configured)`
              : ttl.manual
                ? `Cache TTL ${ttl.text} (manual; display only, not sent to provider)`
                : `Cache TTL ${ttl.text} (provider default; no cache.ttl set)`,
          );
        } else {
          lines.push("Cache TTL not configured (provider default)");
          lines.push("No exact default time is exposed by OpenCode: it sends no cache TTL.");
          lines.push(defaultHint(model));
        }

        if (ttl && ttl.known && ttl.ms && usageCreated !== undefined) {
          const remaining = usageCreated + ttl.ms - now;
          lines.push(
            remaining > 0
              ? `Est. expiry in ~${fmtSpan(remaining)}`
              : `Est. expired ~${fmtSpan(-remaining)} ago`,
          );
        }

        if (usage && (usage.cacheRead > 0 || usage.cacheWrite > 0)) {
          lines.push(`Last step: ${fmtTokens(usage.cacheRead)} read, ${fmtTokens(usage.cacheWrite)} written`);
        }

        if (usageCreated !== undefined) {
          lines.push(`Last request ${fmtAge(now - usageCreated)}`);
        }

        lines.push(`Set: providers.${session.providerId}.settings.cache.ttl`);
        lines.push(`Or: providers.${session.providerId}.models.${session.modelId}.settings.cache.ttl`);
        if (canSetManual) {
          lines.push(ttl && ttl.manual ? "Click badge to edit or clear the manual TTL" : "Click badge to set a manual TTL (display only)");
        } else {
          lines.push("Manual TTL is ignored while a configured cache.ttl is set");
        }

        const row = {
          help: lines.join("\n"),
          helpSide: "bottom",
          align: "center",
          shrink: false,
        };
        if (canSetManual) {
          row.onPress = view.Handler(() => editManualTtl(session));
          row.role = "button";
          row.label = "Set manual cache TTL";
          row.focusable = true;
          row.cursor = "pointer";
        }
        return ui.row(row, [ui.badge({ text: label, variant, mono: true })]);
      });
    },
  });
});
