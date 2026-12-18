window.__ModuleLoader__.load({
  id: '@local/mst-tira-checkin-usage',
  factory(require) {
    var module = { exports: {} };
    var exports = module.exports;

"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src-react/index.tsx
var index_exports = {};
__export(index_exports, {
  PLUGIN_ID: () => PLUGIN_ID,
  _reactReady: () => _reactReady,
  apply: () => apply,
  inject: () => inject
});
module.exports = __toCommonJS(index_exports);
var import_react4 = __toESM(require("react"), 1);

// src-react/CheckinPage.tsx
var import_react2 = __toESM(require("react"), 1);

// src-react/constants.ts
var NS = "mst-tirc";
var PANEL_ID = "mst-tira-checkin-usage";
var STYLE_ID = "mst-tira-checkin-usage-styles";
var API_BASE = "/mst-tira";

// src-react/api.ts
async function request(path, init) {
  const response = await fetch(`${API_BASE}/${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers ?? {} }
  });
  const text = await response.text();
  let payload;
  try {
    payload = text === "" ? {} : JSON.parse(text);
  } catch {
    throw new Error(`\u670D\u52A1\u8FD4\u56DE\u4E86\u975E JSON \u5185\u5BB9\uFF08${response.status}\uFF09`);
  }
  if (!response.ok) {
    const message = payload?.error ?? `\u8BF7\u6C42\u5931\u8D25\uFF08${response.status}\uFF09`;
    throw new Error(message);
  }
  return payload;
}
function fetchSummary(signal) {
  return request("summary", signal === void 0 ? void 0 : { signal });
}
function checkinOne(id) {
  return request(`checkin?id=${encodeURIComponent(id)}`, { method: "POST" });
}
function checkinAll() {
  return request("checkin-all", { method: "POST" });
}
function clearToken(id) {
  return request(`credential?id=${encodeURIComponent(id)}`, { method: "DELETE" });
}
function fetchSettings() {
  return request("settings");
}
function saveSettings(patch) {
  return request("settings", { method: "POST", body: JSON.stringify(patch) });
}
function saveOverrides(overrides) {
  return request("settings", { method: "POST", body: JSON.stringify({ overrides }) });
}
function saveAuthMethod(authMethods) {
  return request("settings", { method: "POST", body: JSON.stringify({ authMethods }) });
}

// src-react/components.tsx
var import_react = __toESM(require("react"), 1);
var EMPTY_DRAFT = { chat: "", models: "" };
function PanelIcon() {
  return import_react.default.createElement(
    "svg",
    { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", "aria-hidden": true },
    import_react.default.createElement("rect", { x: 1.5, y: 2.5, width: 13, height: 11, rx: 2, stroke: "currentColor", strokeWidth: 1.3 }),
    import_react.default.createElement("path", { d: "M4.5 6.5h4M4.5 9h7", stroke: "currentColor", strokeWidth: 1.3, strokeLinecap: "round" }),
    import_react.default.createElement("circle", { cx: 11.5, cy: 6.2, r: 1.5, stroke: "currentColor", strokeWidth: 1.3 })
  );
}
function Tag({ tone, children }) {
  const suffix = tone === void 0 ? "" : ` mst-tirc__tag--${tone}`;
  return import_react.default.createElement("span", { className: `mst-tirc__tag${suffix}` }, children);
}
function rowResultLabel(status, t) {
  if (status === "claimed") return t("rowClaimed");
  if (status === "already") return t("rowAlready");
  if (status === "device-already") return t("rowDevice");
  if (status === "disabled") return t("rowDisabled");
  return t("rowFailed");
}
function formatCredits(value) {
  if (value === void 0 || !Number.isFinite(value)) return "\u2014";
  return String(Math.round(value));
}
function methodLabel(method, t) {
  if (method === "local") return t("methodLocal");
  return t("methodAuthorize");
}
function Field({
  label,
  value,
  placeholder,
  secret,
  onChange
}) {
  return import_react.default.createElement(
    "label",
    { className: "mst-tirc__field" },
    import_react.default.createElement("span", { className: "mst-tirc__fieldLabel" }, label),
    import_react.default.createElement("input", {
      className: "mst-tirc__input",
      type: secret === true ? "password" : "url",
      value,
      placeholder,
      onChange: (event) => onChange(event.target.value)
    })
  );
}
function PlatformRowView({
  row,
  t,
  busy,
  editing,
  draft,
  onDraftChange,
  onStartEdit,
  onCancelEdit,
  onSave,
  onClearToken,
  onCheckin,
  onAuthMethod,
  lastResult
}) {
  const credits = row.usage?.total ?? row.checkin?.credits;
  const checkedIn = row.checkin?.checkedIn === true;
  return import_react.default.createElement(
    "div",
    { className: "mst-tirc__row" },
    import_react.default.createElement(
      "div",
      { className: "mst-tirc__rowmain" },
      import_react.default.createElement(
        "div",
        { className: "mst-tirc__name" },
        row.displayName,
        row.verified ? import_react.default.createElement(Tag, { tone: "accent" }, t("verified")) : import_react.default.createElement(Tag, { tone: "warn" }, t("unverified"))
      ),
      import_react.default.createElement("p", { className: "mst-tirc__desc" }, row.description),
      import_react.default.createElement(
        "div",
        { className: "mst-tirc__tags" },
        import_react.default.createElement(Tag, { tone: row.status === "ready" ? "ok" : "warn" }, row.status === "ready" ? t("statusReady") : t("statusUnconfigured")),
        row.credential.sourceLabel !== void 0 ? import_react.default.createElement(Tag, null, `${t("source")}: ${row.credential.sourceLabel}`) : null,
        row.checkinSupported ? import_react.default.createElement(Tag, null, t("checkinSupported")) : null,
        row.modelSupported ? import_react.default.createElement(Tag, { tone: "accent" }, t("modelSupported")) : import_react.default.createElement(Tag, { tone: "warn" }, t("needsEndpoint")),
        row.checkinSupported ? import_react.default.createElement(Tag, { tone: checkedIn ? "ok" : void 0 }, checkedIn ? t("checkedIn") : t("notCheckedIn")) : null,
        lastResult !== void 0 ? import_react.default.createElement(Tag, { tone: lastResult.status === "claimed" ? "ok" : "warn" }, rowResultLabel(lastResult.status, t)) : null
      ),
      lastResult?.message !== void 0 && lastResult.status !== "claimed" ? import_react.default.createElement("p", { className: "mst-tirc__result mst-tirc__muted" }, lastResult.message) : null,
      import_react.default.createElement(
        "label",
        { className: "mst-tirc__method" },
        import_react.default.createElement("span", { className: "mst-tirc__fieldLabel" }, t("authMethod")),
        import_react.default.createElement(
          "select",
          {
            className: "mst-tirc__select",
            value: row.authMethods.selected,
            disabled: busy,
            onChange: (event) => onAuthMethod(event.target.value)
          },
          row.authMethods.available.map(
            (method) => import_react.default.createElement("option", { key: method, value: method }, methodLabel(method, t))
          )
        )
      ),
      editing ? import_react.default.createElement(
        "div",
        { className: "mst-tirc__editor" },
        import_react.default.createElement(Field, {
          label: t("chatUrl"),
          value: draft.chat,
          placeholder: row.defaultEndpoints.chat || "https://\u2026/v1/chat/completions",
          onChange: (value) => onDraftChange({ chat: value })
        }),
        import_react.default.createElement(Field, {
          label: t("modelsUrl"),
          value: draft.models,
          placeholder: row.defaultEndpoints.models || "https://\u2026/v1/models",
          onChange: (value) => onDraftChange({ models: value })
        }),
        import_react.default.createElement(
          "div",
          { className: "mst-tirc__editorActions" },
          import_react.default.createElement("button", { className: "mst-tirc__btn mst-tirc__btn--primary", onClick: onSave, disabled: busy }, t("save")),
          import_react.default.createElement("button", { className: "mst-tirc__btn", onClick: onCancelEdit }, t("cancel"))
        )
      ) : null
    ),
    import_react.default.createElement(
      "div",
      { className: "mst-tirc__rowside" },
      import_react.default.createElement(
        "div",
        { className: "mst-tirc__metrics" },
        import_react.default.createElement(
          "div",
          null,
          import_react.default.createElement("div", { className: "mst-tirc__metricValue" }, formatCredits(credits)),
          import_react.default.createElement("div", { className: "mst-tirc__metricLabel" }, t("credits"))
        )
      ),
      row.checkinSupported && row.status === "ready" && !editing ? import_react.default.createElement(
        "button",
        { className: "mst-tirc__btn mst-tirc__btn--primary", onClick: onCheckin, disabled: busy },
        busy ? t("checking") : t("checkin")
      ) : null,
      !editing ? import_react.default.createElement("button", { className: "mst-tirc__btn", onClick: onStartEdit, disabled: busy }, t("configure")) : null,
      row.status === "ready" && !editing ? import_react.default.createElement("button", { className: "mst-tirc__btn mst-tirc__btn--danger", onClick: onClearToken, disabled: busy }, t("clear")) : null
    )
  );
}
function draftFrom(row) {
  return {
    chat: row.endpoints.chat === row.defaultEndpoints.chat ? "" : row.endpoints.chat,
    models: row.endpoints.models === row.defaultEndpoints.models ? "" : row.endpoints.models
  };
}
function applyDraft(overrides, id, draft) {
  const next = { ...overrides };
  const entry = {};
  if (draft.chat.trim() !== "") entry.chat = draft.chat.trim();
  if (draft.models.trim() !== "") entry.models = draft.models.trim();
  if (entry.chat === void 0 && entry.models === void 0) delete next[id];
  else next[id] = entry;
  return next;
}

// src-react/CheckinPage.tsx
function CheckinPage({ t }) {
  const [summary, setSummary] = import_react2.default.useState();
  const [settings, setSettings] = import_react2.default.useState();
  const [error, setError] = import_react2.default.useState();
  const [loading, setLoading] = import_react2.default.useState(true);
  const [busy, setBusy] = import_react2.default.useState();
  const [editing, setEditing] = import_react2.default.useState();
  const [draft, setDraft] = import_react2.default.useState(EMPTY_DRAFT);
  const [results, setResults] = import_react2.default.useState({});
  const load = import_react2.default.useCallback(async () => {
    setLoading(true);
    setError(void 0);
    try {
      const [nextSummary, nextSettings] = await Promise.all([fetchSummary(), fetchSettings()]);
      setSummary(nextSummary);
      setSettings(nextSettings);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);
  import_react2.default.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [nextSummary, nextSettings] = await Promise.all([fetchSummary(), fetchSettings()]);
        if (!alive) return;
        setSummary(nextSummary);
        setSettings(nextSettings);
      } catch (cause) {
        if (!alive) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  const runAll = async () => {
    setBusy("__all__");
    setError(void 0);
    try {
      const { rows } = await checkinAll();
      const next = {};
      for (const row of rows) next[row.accountId] = row;
      setResults((previous) => ({ ...previous, ...next }));
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(void 0);
    }
  };
  const runOne = async (id) => {
    setBusy(id);
    setError(void 0);
    try {
      const { row } = await checkinOne(id);
      setResults((previous) => ({ ...previous, [id]: row }));
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(void 0);
    }
  };
  const saveRow = async (row) => {
    setBusy(row.id);
    setError(void 0);
    try {
      const merged = applyDraft(settings?.overrides ?? {}, row.id, draft);
      const next = await saveOverrides(merged);
      setSettings(next);
      setEditing(void 0);
      setDraft(EMPTY_DRAFT);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(void 0);
    }
  };
  const removeToken = async (id) => {
    setBusy(id);
    setError(void 0);
    try {
      await clearToken(id);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(void 0);
    }
  };
  const setAuthMethod = async (id, method) => {
    setBusy(id);
    setError(void 0);
    try {
      const merged = { ...settings?.authMethods ?? {}, [id]: method };
      setSettings(await saveAuthMethod(merged));
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(void 0);
    }
  };
  const toggleAuto = async (enabled) => {
    try {
      setSettings(await saveSettings({ autoCheckin: enabled }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const platforms = summary?.platforms ?? [];
  return import_react2.default.createElement(
    "div",
    { className: "mst-tirc" },
    import_react2.default.createElement(
      "div",
      { className: "mst-tirc__head" },
      import_react2.default.createElement(
        "div",
        null,
        import_react2.default.createElement("h2", { className: "mst-tirc__title" }, t("title")),
        import_react2.default.createElement("p", { className: "mst-tirc__sub" }, t("subtitle"))
      ),
      import_react2.default.createElement(
        "div",
        { className: "mst-tirc__actions" },
        import_react2.default.createElement("button", { className: "mst-tirc__btn", onClick: load, disabled: loading }, t("refresh")),
        import_react2.default.createElement(
          "button",
          { className: "mst-tirc__btn mst-tirc__btn--primary", onClick: runAll, disabled: busy !== void 0 || platforms.length === 0 },
          busy === "__all__" ? t("checking") : t("checkinAll")
        )
      )
    ),
    error !== void 0 ? import_react2.default.createElement("div", { className: "mst-tirc__notice mst-tirc__notice--error" }, `${t("errorTitle")}: ${error}`) : null,
    loading && platforms.length === 0 ? import_react2.default.createElement("div", { className: "mst-tirc__notice" }, t("loading")) : null,
    !loading && platforms.length === 0 ? import_react2.default.createElement("div", { className: "mst-tirc__notice" }, t("empty")) : null,
    import_react2.default.createElement(
      "div",
      { className: "mst-tirc__list" },
      platforms.map(
        (row) => import_react2.default.createElement(PlatformRowView, {
          key: row.id,
          row,
          t,
          busy: busy === row.id,
          editing: editing === row.id,
          draft,
          lastResult: results[row.id],
          onDraftChange: (patch) => setDraft((previous) => ({ ...previous, ...patch })),
          onStartEdit: () => {
            setEditing(row.id);
            setDraft(draftFrom(row));
          },
          onCancelEdit: () => {
            setEditing(void 0);
            setDraft(EMPTY_DRAFT);
          },
          onSave: () => saveRow(row),
          onClearToken: () => removeToken(row.id),
          onCheckin: () => runOne(row.id),
          onAuthMethod: (method) => setAuthMethod(row.id, method)
        })
      )
    ),
    import_react2.default.createElement(
      "div",
      { className: "mst-tirc__section" },
      import_react2.default.createElement("div", { className: "mst-tirc__sectionTitle" }, t("settingsTitle")),
      import_react2.default.createElement(
        "label",
        { className: "mst-tirc__switch" },
        import_react2.default.createElement("input", {
          type: "checkbox",
          checked: settings?.autoCheckin === true,
          onChange: (event) => toggleAuto(event.target.checked),
          disabled: settings === void 0
        }),
        import_react2.default.createElement("span", null, t("autoCheckin"))
      ),
      import_react2.default.createElement("p", { className: "mst-tirc__hint" }, t("autoCheckinHint")),
      import_react2.default.createElement("p", { className: "mst-tirc__hint" }, t("configureHint"))
    )
  );
}

// src-react/CreditsDock.tsx
var import_react3 = __toESM(require("react"), 1);
function creditsOf(row) {
  const value = row.usage?.total ?? row.checkin?.credits;
  return typeof value === "number" && Number.isFinite(value) ? value : void 0;
}
function platformOfProvider(provider) {
  if (typeof provider !== "string" || provider === "") return void 0;
  const base = provider.replace(/-vision$/, "").toLowerCase();
  if (base.includes("workbuddy")) return "workbuddy";
  if (base.includes("trae")) return "trae";
  return base.replace(/^(mst-|dsh-|tira-)+/, "");
}
function selectedPlatform(summary, provider) {
  const id = platformOfProvider(provider);
  if (id === void 0) return void 0;
  return summary?.platforms.find((row) => row.id === id);
}
function CreditsDock({
  t,
  useProjection
}) {
  const [summary, setSummary] = import_react3.default.useState();
  const [failed, setFailed] = import_react3.default.useState(false);
  import_react3.default.useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    const load = async () => {
      try {
        const next = await fetchSummary(controller.signal);
        if (!alive) return;
        setSummary(next);
        setFailed(false);
      } catch {
        if (alive && !controller.signal.aborted) setFailed(true);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 3e5);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      alive = false;
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, []);
  const raw = useProjection?.("modelSelection");
  const projection = raw;
  const provider = projection?.next?.provider ?? projection?.lastUsed?.provider;
  const row = selectedPlatform(summary, provider);
  const credits = row === void 0 ? void 0 : creditsOf(row);
  if (credits === void 0) {
    if (summary === void 0 || provider === void 0) {
      return import_react3.default.createElement(
        "div",
        { className: failed ? "mst-tirc__dock mst-tirc__dock--error" : "mst-tirc__dock mst-tirc__dock--loading" },
        failed ? t("dockFailed") : t("dockLoading")
      );
    }
    return null;
  }
  return import_react3.default.createElement(
    "div",
    { className: "mst-tirc__dock", "data-mst-tira-credits": "true" },
    import_react3.default.createElement("span", { className: "mst-tirc__dockLabel" }, row?.displayName ?? ""),
    import_react3.default.createElement("span", { className: "mst-tirc__dockValue" }, Math.round(credits).toLocaleString("en-US"))
  );
}

// src-react/host.ts
function injectStyle(id, css) {
  const targetId = id || STYLE_ID;
  if (document.getElementById(targetId)) return () => {
  };
  const el = document.createElement("style");
  el.id = targetId;
  el.textContent = css;
  document.head.appendChild(el);
  return () => {
    if (el.parentNode) el.parentNode.removeChild(el);
  };
}

// src-react/i18n.ts
var zh = {
  panel: "\u7B7E\u5230\u4E0E\u7528\u91CF",
  title: "\u7B7E\u5230\u4E0E\u7528\u91CF",
  subtitle: "\u7EDF\u4E00\u7B7E\u5230\u3001\u67E5\u770B\u79EF\u5206\u3001\u76F4\u63A5\u4F7F\u7528\u5404\u5E73\u53F0\u6A21\u578B",
  refresh: "\u5237\u65B0",
  checkinAll: "\u4E00\u952E\u5168\u7B7E",
  checkin: "\u7B7E\u5230",
  checking: "\u6267\u884C\u4E2D\u2026",
  configure: "\u914D\u7F6E",
  clear: "\u6E05\u9664\u51ED\u636E",
  save: "\u4FDD\u5B58",
  cancel: "\u53D6\u6D88",
  verified: "\u9ED8\u8BA4\u53EF\u7528",
  unverified: "\u9700\u586B\u5730\u5740",
  needsEndpoint: "\u672A\u586B\u8BF7\u6C42\u5730\u5740",
  chatUrl: "\u5BF9\u8BDD\u5730\u5740",
  modelsUrl: "\u6A21\u578B\u76EE\u5F55\u5730\u5740",
  authMethod: "\u51ED\u636E\u83B7\u53D6\u65B9\u5F0F",
  methodLocal: "\u672C\u5730\u5BA2\u6237\u7AEF",
  methodAuthorize: "\u6D4F\u89C8\u5668\u6388\u6743",
  statusReady: "\u5DF2\u914D\u7F6E",
  statusUnconfigured: "\u672A\u914D\u7F6E",
  source: "\u6765\u6E90",
  credits: "\u79EF\u5206",
  dockCredits: "\u79EF\u5206\u603B\u989D",
  dockFailed: "\u79EF\u5206\u8BFB\u53D6\u5931\u8D25",
  dockLoading: "\u79EF\u5206\u8BFB\u53D6\u4E2D\u2026",
  dockNoPlatform: "\u5F53\u524D\u6A21\u578B",
  checkedIn: "\u4ECA\u65E5\u5DF2\u7B7E",
  notCheckedIn: "\u4ECA\u65E5\u672A\u7B7E",
  checkinSupported: "\u652F\u6301\u7B7E\u5230",
  modelSupported: "\u53EF\u63A5\u5165\u6A21\u578B",
  autoCheckin: "\u81EA\u52A8\u7B7E\u5230",
  autoCheckinHint: "\u9ED8\u8BA4\u5173\u95ED\u3002\u5F00\u542F\u540E\u6BCF\u5929\u5728\u968F\u673A\u65F6\u6BB5\u6267\u884C\u4E00\u6B21\uFF0C\u907F\u514D\u96F6\u70B9\u62E5\u6324\u3002",
  loading: "\u8BFB\u53D6\u4E2D\u2026",
  empty: "\u8FD8\u6CA1\u6709\u914D\u7F6E\u4EFB\u4F55\u5E73\u53F0",
  errorTitle: "\u8BFB\u53D6\u5931\u8D25",
  settingsTitle: "\u8BBE\u7F6E",
  noCredentials: "\u672A\u914D\u7F6E\u51ED\u636E",
  configureHint: "\u4F18\u5148\u8BFB\u53D6\u672C\u5730\u5BA2\u6237\u7AEF\u767B\u5F55\u6001\uFF1B\u6CA1\u6709\u5219\u8D70\u6D4F\u89C8\u5668\u6388\u6743\u3002",
  cleared: "\u51ED\u636E\u5DF2\u6E05\u9664",
  saved: "\u5DF2\u4FDD\u5B58",
  checkinDone: "\u7B7E\u5230\u5B8C\u6210",
  rowClaimed: "\u5DF2\u9886\u53D6",
  rowAlready: "\u4ECA\u65E5\u5DF2\u7B7E",
  rowDevice: "\u8BBE\u5907\u4ECA\u65E5\u5DF2\u7528\u5B8C",
  rowDisabled: "\u8BE5\u5E73\u53F0\u4E0D\u652F\u6301\u7B7E\u5230",
  rowFailed: "\u5931\u8D25"
};
var en = {
  panel: "Check-in & Usage",
  title: "Check-in & Usage",
  subtitle: "One place to check in, watch credits and use each platform model",
  refresh: "Refresh",
  checkinAll: "Check in all",
  checkin: "Check in",
  checking: "Running\u2026",
  configure: "Configure",
  clear: "Clear credential",
  save: "Save",
  cancel: "Cancel",
  verified: "Works out of the box",
  unverified: "Needs a URL",
  needsEndpoint: "No request URL yet",
  chatUrl: "Chat URL",
  modelsUrl: "Model list URL",
  authMethod: "How to get the token",
  methodLocal: "Local client",
  methodAuthorize: "Browser authorization",
  statusReady: "Configured",
  statusUnconfigured: "Not configured",
  source: "Source",
  credits: "Credits",
  dockCredits: "Total credits",
  dockFailed: "Failed to read credits",
  dockLoading: "Loading credits\u2026",
  dockNoPlatform: "Current model",
  checkedIn: "Checked in today",
  notCheckedIn: "Not checked in today",
  checkinSupported: "Check-in supported",
  modelSupported: "Model access",
  autoCheckin: "Automatic check-in",
  autoCheckinHint: "Off by default. When on, runs once a day at a random minute to avoid the midnight crowd.",
  loading: "Loading\u2026",
  empty: "No platform configured yet",
  errorTitle: "Failed to load",
  settingsTitle: "Settings",
  noCredentials: "No credential",
  configureHint: "Local client login first, then browser authorization.",
  cleared: "Credential cleared",
  saved: "Saved",
  checkinDone: "Check-in finished",
  rowClaimed: "Claimed",
  rowAlready: "Already checked in",
  rowDevice: "Device quota used for today",
  rowDisabled: "This platform has no check-in",
  rowFailed: "Failed"
};

// src-react/styles.ts
var CSS = `
.mst-tirc {
  --mst-line: var(--dsw-alias-border-neutral, rgba(128,128,128,.28));
  --mst-muted: var(--dsw-alias-text-neutral-secondary, rgba(120,120,120,.95));
  --mst-text: var(--dsw-alias-text-neutral, currentColor);
  --mst-bg-subtle: var(--dsw-alias-bg-neutral-subtle, rgba(128,128,128,.06));
  --mst-accent: var(--dsw-alias-brand-primary, #b3352b);
  --mst-ok: var(--dsw-alias-text-success, #2f7d32);
  --mst-warn: var(--dsw-alias-text-warning, #b26a00);

  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px 24px 32px;
  color: var(--mst-text);
  font-size: 13px;
  line-height: 1.6;
  overflow-y: auto;
  height: 100%;
  box-sizing: border-box;
}

.mst-tirc__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.mst-tirc__title { font-size: 18px; font-weight: 600; letter-spacing: .02em; margin: 0; }
.mst-tirc__sub { color: var(--mst-muted); margin: 4px 0 0; }
.mst-tirc__actions { display: flex; align-items: center; gap: 8px; flex: none; }

.mst-tirc__btn {
  appearance: none;
  border: 1px solid var(--mst-line);
  background: transparent;
  color: inherit;
  border-radius: 6px;
  padding: 5px 12px;
  font-size: 12px;
  cursor: pointer;
  transition: background .15s ease, border-color .15s ease;
  font-family: inherit;
}
.mst-tirc__btn:hover:not(:disabled) { background: var(--mst-bg-subtle); }
.mst-tirc__btn:disabled { opacity: .5; cursor: not-allowed; }
.mst-tirc__btn--primary { border-color: var(--mst-accent); color: var(--mst-accent); font-weight: 600; }
.mst-tirc__btn--primary:hover:not(:disabled) { background: color-mix(in srgb, var(--mst-accent) 10%, transparent); }
.mst-tirc__btn--danger { color: var(--mst-warn); }

.mst-tirc__list { display: flex; flex-direction: column; border-top: 1px solid var(--mst-line); }

.mst-tirc__row { display: grid; grid-template-columns: 1fr auto; gap: 12px; padding: 14px 0; border-bottom: 1px solid var(--mst-line); }
.mst-tirc__rowmain { min-width: 0; }
.mst-tirc__name { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 14px; }
.mst-tirc__desc { color: var(--mst-muted); margin: 2px 0 8px; }

.mst-tirc__tags { display: flex; flex-wrap: wrap; gap: 6px; }
.mst-tirc__tag {
  border: 1px solid var(--mst-line);
  border-radius: 4px;
  padding: 1px 7px;
  font-size: 11px;
  color: var(--mst-muted);
  white-space: nowrap;
}
.mst-tirc__tag--ok { color: var(--mst-ok); border-color: color-mix(in srgb, var(--mst-ok) 45%, transparent); }
.mst-tirc__tag--warn { color: var(--mst-warn); border-color: color-mix(in srgb, var(--mst-warn) 45%, transparent); }
.mst-tirc__tag--accent { color: var(--mst-accent); border-color: color-mix(in srgb, var(--mst-accent) 45%, transparent); }

.mst-tirc__rowside { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
.mst-tirc__metrics { display: flex; gap: 14px; text-align: right; }
.mst-tirc__metricValue { font-size: 16px; font-weight: 600; font-variant-numeric: tabular-nums; }
.mst-tirc__metricLabel { font-size: 11px; color: var(--mst-muted); }

.mst-tirc__editor { grid-column: 1 / -1; display: flex; flex-direction: column; gap: 10px; margin-top: 10px; }
.mst-tirc__field { display: flex; flex-direction: column; gap: 4px; }
.mst-tirc__fieldLabel { font-size: 11px; color: var(--mst-muted); }
.mst-tirc__method { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
.mst-tirc__select {
  border: 1px solid var(--mst-line);
  background: transparent;
  color: inherit;
  border-radius: 6px;
  padding: 3px 8px;
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
}
.mst-tirc__select:focus { outline: 2px solid color-mix(in srgb, var(--mst-accent) 45%, transparent); outline-offset: 1px; }
.mst-tirc__editorActions { display: flex; gap: 8px; }
.mst-tirc__input {
  flex: 1;
  border: 1px solid var(--mst-line);
  background: transparent;
  color: inherit;
  border-radius: 6px;
  padding: 6px 10px;
  font-size: 12px;
  font-family: inherit;
}
.mst-tirc__input:focus { outline: 2px solid color-mix(in srgb, var(--mst-accent) 45%, transparent); outline-offset: 1px; }

.mst-tirc__notice {
  border: 1px solid var(--mst-line);
  border-radius: 6px;
  padding: 10px 12px;
  background: var(--mst-bg-subtle);
  color: var(--mst-muted);
}
.mst-tirc__notice--error { color: var(--mst-warn); border-color: color-mix(in srgb, var(--mst-warn) 45%, transparent); }

.mst-tirc__section { border-top: 1px solid var(--mst-line); padding-top: 14px; }
.mst-tirc__sectionTitle { font-weight: 600; margin-bottom: 8px; }
.mst-tirc__switch { display: flex; align-items: center; gap: 10px; cursor: pointer; }
.mst-tirc__switch input { width: 16px; height: 16px; accent-color: var(--mst-accent); cursor: pointer; }
.mst-tirc__hint { color: var(--mst-muted); margin-top: 6px; }
.mst-tirc__muted { color: var(--mst-muted); }
.mst-tirc__result { font-size: 12px; }

/* \u8F93\u5165\u6846\u4E0B\u65B9\u7684\u79EF\u5206\u5408\u8BA1\uFF08conversation.composer.dock\uFF09\u3002 */
.mst-tirc__dock {
  --mst-muted: var(--dsw-alias-text-neutral-secondary, rgba(120,120,120,.95));
  --mst-text: var(--dsw-alias-text-neutral, currentColor);
  --mst-warn: var(--dsw-alias-text-warning, #b26a00);

  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  padding: 2px 4px 4px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--mst-muted);
  font-variant-numeric: tabular-nums;
}
.mst-tirc__dockLabel { white-space: nowrap; }
.mst-tirc__dockValue { font-weight: 600; color: var(--mst-text); }
.mst-tirc__dockItems { display: inline-flex; flex-wrap: wrap; gap: 2px 10px; }
.mst-tirc__dockItem { white-space: nowrap; }
.mst-tirc__dock--error { color: var(--mst-warn); }
`;

// src-react/index.tsx
var useReact = import_react4.default;
function apply(ctx) {
  ctx.effect(() => injectStyle("mst-tira-checkin-usage-styles", CSS), "mst-tira-checkin-usage: styles");
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), "mst-tira-checkin-usage: dictionaries");
  const t = ctx.locale.bind(NS);
  ctx.effect(() => {
    const offPanel = ctx.slots.inject(
      "sidebar.panellist",
      () => ctx.slots.register(
        { name: "sidebar.panellist", id: PANEL_ID, order: 4, label: () => t("panel"), locale: NS },
        PanelIcon
      )
    );
    const offMain = ctx.slots.inject(
      "main",
      () => ctx.slots.register({ name: "main", key: PANEL_ID, locale: NS }, () => import_react4.default.createElement(CheckinPage, { t }))
    );
    const offDock = ctx.slots.inject(
      "conversation.input.right",
      () => ctx.slots.register(
        { name: "conversation.input.right", id: "mst-tira-credits", order: 6, locale: NS },
        (props) => import_react4.default.createElement(CreditsDock, { t, useProjection: props.useProjection })
      )
    );
    return () => {
      offPanel();
      offMain();
      offDock();
    };
  }, "mst-tira-checkin-usage: slots");
}
var inject = ["slots", "locale", "layout"];
var PLUGIN_ID = "@local/mst-tira-checkin-usage";
var _reactReady = Boolean(useReact);

    return module.exports;
  },
});
