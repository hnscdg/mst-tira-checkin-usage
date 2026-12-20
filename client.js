window.__ModuleLoader__.load({
  id: 'mst-tira-checkin-usage',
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
    const error = new Error(message);
    error.status = response.status;
    throw error;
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
function startAuthorization(id) {
  return request(`authorize?id=${encodeURIComponent(id)}`, { method: "POST" });
}
function fetchAuthorization(id) {
  return request(`authorize?id=${encodeURIComponent(id)}`);
}
function answerAuthorization(id, value) {
  return request("authorize/answer", { method: "POST", body: JSON.stringify({ id, value }) });
}
function cancelAuthorization(id) {
  return request("authorize/cancel", { method: "POST", body: JSON.stringify({ id }) });
}
function fetchSettings() {
  return request("settings");
}
function refreshLocal(id) {
  return request(`refresh-local?id=${encodeURIComponent(id)}`, { method: "POST" });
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
var EMPTY_DRAFT = { chat: "", models: "", checkinStatusUrl: "", checkinClaimUrl: "", usageUrl: "" };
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
  if (status === "restricted") return t("rowRestricted");
  return t("rowFailed");
}
function formatNumber(value) {
  if (value === void 0 || !Number.isFinite(value)) return "\u2014";
  return Math.round(value).toLocaleString("en-US");
}
function unlockTime(until) {
  const date = new Date(until);
  const pad = (value) => value < 10 ? `0${value}` : String(value);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function quotaNoteOf(quota, t) {
  if (quota === void 0) return void 0;
  const remaining = quota.total ?? quota.windows?.[0]?.remaining;
  if (remaining === void 0) return void 0;
  const head = quota.limit === void 0 ? `${t("quotaLabel")} ${formatNumber(remaining)}` : `${t("quotaLabel")} ${formatNumber(remaining)} / ${formatNumber(quota.limit)}`;
  return quota.label === void 0 ? head : `${head}\uFF08${quota.label}\uFF09`;
}
function balanceNoteOf(balance, t) {
  if (balance === void 0 || typeof balance.total !== "number") return void 0;
  return `${t("balanceLabel")} \xA5${balance.total.toFixed(2)}`;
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
  onLogin,
  onAnswer,
  onCancelAuth,
  onOpenUrl,
  auth,
  lastResult
}) {
  const [answer, setAnswer] = import_react.default.useState("");
  const credits = row.usage?.total ?? row.checkin?.credits;
  const checkedIn = row.checkin?.checkedIn === true;
  const notes = [quotaNoteOf(row.usage?.quota, t), balanceNoteOf(row.usage?.balance, t)].filter(
    (note) => note !== void 0
  );
  const meta = [];
  if (row.credential.sourceLabel !== void 0) meta.push(`${t("source")}: ${row.credential.sourceLabel}`);
  if (row.checkinSupported) meta.push(t("checkinSupported"));
  if (row.modelSupported) meta.push(t("modelSupported"));
  return import_react.default.createElement(
    "div",
    { className: "mst-tirc__row" },
    import_react.default.createElement(
      "div",
      { className: "mst-tirc__rowhead" },
      import_react.default.createElement(
        "div",
        { className: "mst-tirc__name" },
        row.displayName,
        row.verified ? import_react.default.createElement(Tag, { tone: "accent" }, t("verified")) : import_react.default.createElement(Tag, { tone: "warn" }, t("unverified"))
      ),
      // 余额放在名字行右侧：不再单独占一列，行内宽度全部留给内容。
      import_react.default.createElement(
        "div",
        { className: "mst-tirc__amount" },
        import_react.default.createElement("span", { className: "mst-tirc__amountValue" }, formatNumber(credits)),
        import_react.default.createElement(
          "span",
          { className: "mst-tirc__amountUnit" },
          row.usage?.unit === "balance" ? t("balanceLabel") : row.usage?.unit === "percent" ? t("percentLabel") : t("credits")
        )
      )
    ),
    import_react.default.createElement(
      "p",
      { className: "mst-tirc__desc" },
      row.description,
      meta.length > 0 ? ` \xB7 ${meta.join(" \xB7 ")}` : ""
    ),
    import_react.default.createElement(
      "div",
      { className: "mst-tirc__tags" },
      import_react.default.createElement(Tag, { tone: row.status === "ready" ? "ok" : "warn" }, row.status === "ready" ? t("statusReady") : t("statusUnconfigured")),
      row.checkinSupported ? import_react.default.createElement(Tag, { tone: checkedIn ? "ok" : void 0 }, checkedIn ? t("checkedIn") : t("notCheckedIn")) : null,
      // 风控冷却单独一个徽标：写明几点恢复，别让用户以为再点一次就能好。
      row.restriction !== void 0 ? import_react.default.createElement(Tag, { tone: "warn" }, `${t("rowRestricted")} \xB7 ${t("restrictionUntil")} ${unlockTime(row.restriction.until)}`) : null,
      // 状态徽标已经写了「今日已签」时，结果同样是「already」就不再重复一个。
      lastResult !== void 0 && lastResult.status !== "restricted" && !(lastResult.status === "already" && checkedIn) ? import_react.default.createElement(Tag, { tone: lastResult.status === "claimed" ? "ok" : "warn" }, rowResultLabel(lastResult.status, t)) : null,
      // 平台名旁边已经写了「需填地址」，这里就不再重复一个徽标。
      !row.modelSupported && row.verified ? import_react.default.createElement(Tag, { tone: "warn" }, t("needsEndpoint")) : null,
      // 上游要求客户端签名这类「插件做不到」的情况，明确标出来，不留空白。
      row.checkinSupported === false && row.checkinUnavailableReason !== void 0 ? import_react.default.createElement(Tag, { tone: "warn" }, t("checkinUnavailable")) : null
    ),
    // 套餐额度 / 账户余额明细排在徽标下面，弱化成一行小字。
    notes.length > 0 ? import_react.default.createElement(
      "div",
      { className: "mst-tirc__notes" },
      notes.map((note, index) => import_react.default.createElement("span", { key: index, className: "mst-tirc__note" }, note))
    ) : null,
    row.checkinSupported === false && row.checkinUnavailableReason !== void 0 ? import_react.default.createElement("p", { className: "mst-tirc__notes mst-tirc__muted" }, row.checkinUnavailableReason) : null,
    row.restriction !== void 0 ? import_react.default.createElement("p", { className: "mst-tirc__notes mst-tirc__muted" }, t("restrictionHint")) : null,
    lastResult?.message !== void 0 && lastResult.status !== "claimed" ? import_react.default.createElement("p", { className: "mst-tirc__result mst-tirc__muted" }, lastResult.message) : null,
    auth !== void 0 && auth.status !== "idle" ? import_react.default.createElement(
      "div",
      { className: "mst-tirc__auth" },
      auth.notice !== void 0 && auth.notice.message !== "" ? import_react.default.createElement(
        "p",
        { className: "mst-tirc__authNotice" },
        auth.notice.message,
        auth.notice.url !== void 0 && auth.notice.url !== "" ? import_react.default.createElement(
          "button",
          { className: "mst-tirc__linkBtn", onClick: () => onOpenUrl(auth.notice?.url ?? "") },
          t("authOpenPage")
        ) : null
      ) : null,
      auth.prompt !== void 0 ? import_react.default.createElement(
        "div",
        { className: "mst-tirc__authPrompt" },
        import_react.default.createElement("input", {
          className: "mst-tirc__input",
          type: auth.prompt.kind === "secret" ? "password" : "text",
          value: answer,
          placeholder: auth.prompt.placeholder ?? t("authPlaceholder"),
          onChange: (event) => setAnswer(event.target.value)
        }),
        import_react.default.createElement(
          "button",
          { className: "mst-tirc__btn mst-tirc__btn--primary", onClick: () => onAnswer(answer), disabled: busy },
          t("authSubmit")
        ),
        import_react.default.createElement("button", { className: "mst-tirc__btn", onClick: onCancelAuth }, t("authCancel"))
      ) : null,
      auth.status !== "running" && auth.message !== void 0 && auth.message !== "" ? import_react.default.createElement("p", { className: "mst-tirc__authResult" }, auth.message) : null
    ) : null,
    import_react.default.createElement(
      "div",
      { className: "mst-tirc__controls" },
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
      // 操作按钮压成底部一行横排小按钮，占位最小；「清除凭据」弱化成文字。
      !editing ? import_react.default.createElement(
        "div",
        { className: "mst-tirc__rowActions" },
        row.checkinSupported && row.status === "ready" && row.restriction === void 0 ? import_react.default.createElement(
          "button",
          { className: "mst-tirc__btn mst-tirc__btn--sm mst-tirc__btn--primary", onClick: onCheckin, disabled: busy },
          busy ? t("checking") : t("checkin")
        ) : null,
        import_react.default.createElement(
          "button",
          { className: "mst-tirc__btn mst-tirc__btn--sm", onClick: onLogin, disabled: busy },
          row.status === "ready" ? t("relogin") : t("login")
        ),
        import_react.default.createElement(
          "button",
          { className: "mst-tirc__btn mst-tirc__btn--sm", onClick: onStartEdit, disabled: busy },
          t("configure")
        ),
        row.status === "ready" ? import_react.default.createElement(
          "button",
          { className: "mst-tirc__btn mst-tirc__btn--sm mst-tirc__btn--ghost", onClick: onClearToken, disabled: busy },
          t("clear")
        ) : null
      ) : null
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
      import_react.default.createElement(Field, {
        label: t("checkinStatusUrl"),
        value: draft.checkinStatusUrl,
        placeholder: row.checkinDefaults?.statusUrl || "https://\u2026/checkin/status",
        onChange: (value) => onDraftChange({ checkinStatusUrl: value })
      }),
      import_react.default.createElement(Field, {
        label: t("checkinClaimUrl"),
        value: draft.checkinClaimUrl,
        placeholder: row.checkinDefaults?.claimUrl || "https://\u2026/checkin/claim",
        onChange: (value) => onDraftChange({ checkinClaimUrl: value })
      }),
      import_react.default.createElement(Field, {
        label: t("usageUrl"),
        value: draft.usageUrl,
        placeholder: row.usageDefaultUrl || "https://\u2026/credits/summary",
        onChange: (value) => onDraftChange({ usageUrl: value })
      }),
      import_react.default.createElement(
        "div",
        { className: "mst-tirc__editorActions" },
        import_react.default.createElement("button", { className: "mst-tirc__btn mst-tirc__btn--primary", onClick: onSave, disabled: busy }, t("save")),
        import_react.default.createElement("button", { className: "mst-tirc__btn", onClick: onCancelEdit }, t("cancel"))
      )
    ) : null
  );
}
function draftFrom(row) {
  const override = row.overrides ?? {};
  return {
    chat: row.endpoints.chat === row.defaultEndpoints.chat ? "" : row.endpoints.chat,
    models: row.endpoints.models === row.defaultEndpoints.models ? "" : row.endpoints.models,
    checkinStatusUrl: typeof override.statusUrl === "string" ? override.statusUrl : "",
    checkinClaimUrl: typeof override.claimUrl === "string" ? override.claimUrl : "",
    usageUrl: typeof override.usageUrl === "string" ? override.usageUrl : ""
  };
}
function applyDraft(overrides, id, draft) {
  const next = { ...overrides };
  const entry = {};
  if (draft.chat.trim() !== "") entry.chat = draft.chat.trim();
  if (draft.models.trim() !== "") entry.models = draft.models.trim();
  if (draft.checkinStatusUrl.trim() !== "") entry.statusUrl = draft.checkinStatusUrl.trim();
  if (draft.checkinClaimUrl.trim() !== "") entry.claimUrl = draft.checkinClaimUrl.trim();
  if (draft.usageUrl.trim() !== "") entry.usageUrl = draft.usageUrl.trim();
  if (Object.keys(entry).length === 0) delete next[id];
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
  const [auth, setAuth] = import_react2.default.useState({});
  const openedUrls = import_react2.default.useRef({});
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
  const login = async (id) => {
    setBusy(id);
    setError(void 0);
    try {
      const local = await refreshLocal(id);
      if (local?.ok === true) {
        setAuth((previous) => ({ ...previous, [id]: { status: "authorized", message: t("loginFromLocal") } }));
        await load();
        return;
      }
      setAuth((previous) => ({ ...previous, [id]: { status: "running", notice: { message: t("loginLocalFailed") } } }));
      const started = await startAuthorization(id);
      if (started?.started !== true) {
        setError(started?.message ?? "\u65E0\u6CD5\u5F00\u59CB\u6388\u6743");
        setAuth((previous) => ({ ...previous, [id]: { status: "failed", message: started?.message ?? "\u65E0\u6CD5\u5F00\u59CB\u6388\u6743" } }));
        return;
      }
      openedUrls.current[id] = false;
    } catch (cause) {
      const status = cause?.status;
      const message = status === 404 ? "\u5BBF\u4E3B\u8FD8\u5728\u8DD1\u65E7\u7248\u63D2\u4EF6\uFF1A\u91CD\u542F DSH \u540E\u518D\u70B9\u4E00\u6B21\uFF08\u4FA7\u680F\u518D\u6309 Ctrl+R \u5237\u65B0\uFF09" : cause instanceof Error ? cause.message : String(cause);
      setError(message);
      setAuth((previous) => ({ ...previous, [id]: { status: "failed", message } }));
    } finally {
      setBusy(void 0);
    }
  };
  const answer = async (id, value) => {
    try {
      await answerAuthorization(id, value);
      setAuth((previous) => ({ ...previous, [id]: { ...previous[id], prompt: void 0 } }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const cancelAuth = async (id) => {
    try {
      await cancelAuthorization(id);
      setAuth((previous) => ({ ...previous, [id]: { status: "cancelled", message: "\u5DF2\u53D6\u6D88" } }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const openUrl = (id, url) => {
    if (url === "" || openedUrls.current[id] === true) return;
    openedUrls.current[id] = true;
    window.open(url, "_blank", "noopener");
  };
  const reloadPlugin = () => {
    window.location.reload();
  };
  import_react2.default.useEffect(() => {
    const running = Object.keys(auth).filter((key) => auth[key]?.status === "running");
    if (running.length === 0) return void 0;
    const timer = window.setInterval(() => {
      for (const key of running) {
        void fetchAuthorization(key).then((next) => {
          setAuth((previous) => ({ ...previous, [key]: next }));
          if (next.notice?.url !== void 0) openUrl(key, next.notice.url);
          if (next.status === "authorized") void load();
          else if (next.status === "cancelled" || next.status === "failed") {
            setAuth((previous) => ({ ...previous, [key]: { ...next, message: `${next.message} ${t("loginHintReclient")}` } }));
          }
        }).catch(() => {
        });
      }
    }, 800);
    return () => window.clearInterval(timer);
  }, [auth, load]);
  const platforms = summary?.platforms ?? [];
  const modelPlatforms = platforms.filter((row) => row.modelSupported);
  const checkinOnlyPlatforms = platforms.filter((row) => !row.modelSupported);
  const renderRow = (row) => import_react2.default.createElement(PlatformRowView, {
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
    onAuthMethod: (method) => setAuthMethod(row.id, method),
    onLogin: () => login(row.id),
    onAnswer: (value) => answer(row.id, value),
    onCancelAuth: () => cancelAuth(row.id),
    onOpenUrl: (url) => openUrl(row.id, url),
    auth: auth[row.id]
  });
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
          { className: "mst-tirc__btn", onClick: reloadPlugin, title: t("reloadPluginHint") },
          t("reloadPlugin")
        ),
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
      modelPlatforms.length > 0 ? import_react2.default.createElement(
        "div",
        { className: "mst-tirc__group mst-tirc__group--model" },
        import_react2.default.createElement("div", { className: "mst-tirc__groupTitle" }, t("groupModel")),
        import_react2.default.createElement("p", { className: "mst-tirc__groupHint" }, t("groupModelHint"))
      ) : null,
      modelPlatforms.map(renderRow),
      checkinOnlyPlatforms.length > 0 ? import_react2.default.createElement(
        "div",
        { className: "mst-tirc__group mst-tirc__group--checkin" },
        import_react2.default.createElement("div", { className: "mst-tirc__groupTitle" }, t("groupCheckinOnly")),
        import_react2.default.createElement("p", { className: "mst-tirc__groupHint" }, t("groupCheckinOnlyHint"))
      ) : null,
      checkinOnlyPlatforms.map(renderRow)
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
var REFRESH_MS = 8 * 60 * 60 * 1e3;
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
  const loadedAt = import_react3.default.useRef(0);
  import_react3.default.useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    const load = async () => {
      loadedAt.current = Date.now();
      try {
        const next = await fetchSummary(controller.signal);
        if (!alive) return;
        setSummary(next);
        setFailed(false);
      } catch {
        if (alive && !controller.signal.aborted) setFailed(true);
      }
    };
    const loadIfStale = () => {
      if (Date.now() - loadedAt.current >= REFRESH_MS) void load();
    };
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    window.addEventListener("focus", loadIfStale);
    return () => {
      alive = false;
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", loadIfStale);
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
  reloadPlugin: "\u91CD\u65B0\u52A0\u8F7D\u63D2\u4EF6",
  reloadPluginHint: "\u91CD\u65B0\u8F7D\u5165\u63D2\u4EF6\u754C\u9762\uFF0C\u5E94\u7528\u6700\u65B0\u4EE3\u7801\uFF08\u5BBF\u4E3B index.js \u7684\u6539\u52A8\u4ECD\u9700\u91CD\u542F DSH\uFF09",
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
  checkinStatusUrl: "\u7B7E\u5230\u72B6\u6001\u5730\u5740",
  checkinClaimUrl: "\u7B7E\u5230\u9886\u53D6\u5730\u5740",
  usageUrl: "\u79EF\u5206\u5730\u5740",
  checkinUnavailable: "\u7B7E\u5230\u9700\u5728\u5BA2\u6237\u7AEF\u5B8C\u6210",
  authMethod: "\u51ED\u636E\u83B7\u53D6\u65B9\u5F0F",
  methodLocal: "\u672C\u5730\u5BA2\u6237\u7AEF",
  methodAuthorize: "\u6D4F\u89C8\u5668\u6388\u6743",
  statusReady: "\u5DF2\u914D\u7F6E",
  statusUnconfigured: "\u672A\u914D\u7F6E",
  source: "\u6765\u6E90",
  credits: "\u79EF\u5206",
  quotaLabel: "\u5957\u9910\u989D\u5EA6",
  balanceLabel: "\u8D26\u6237\u4F59\u989D",
  percentLabel: "\u5269\u4F59\u989D\u5EA6",
  dockCredits: "\u79EF\u5206\u603B\u989D",
  dockFailed: "\u79EF\u5206\u8BFB\u53D6\u5931\u8D25",
  dockLoading: "\u79EF\u5206\u8BFB\u53D6\u4E2D\u2026",
  dockNoPlatform: "\u5F53\u524D\u6A21\u578B",
  checkedIn: "\u4ECA\u65E5\u5DF2\u7B7E",
  notCheckedIn: "\u4ECA\u65E5\u672A\u7B7E",
  checkinSupported: "\u652F\u6301\u7B7E\u5230",
  modelSupported: "\u53EF\u63A5\u5165\u6A21\u578B",
  groupModel: "\u53EF\u63A5\u5165\u6A21\u578B",
  groupModelHint: "\u4EE5\u4E0B\u5E73\u53F0\u53EF\u6CE8\u518C\u4E3A DSH \u6A21\u578B\uFF0C\u540C\u65F6\u652F\u6301\u7B7E\u5230\u4E0E\u79EF\u5206\u3002",
  groupCheckinOnly: "\u4EC5\u7B7E\u5230\u4E0E\u79EF\u5206",
  groupCheckinOnlyHint: "\u4EE5\u4E0B\u5E73\u53F0\u4E0D\u63D0\u4F9B\u6A21\u578B\uFF08\u5B98\u65B9\u9650\u5236\u975E\u5BA2\u6237\u7AEF\u8C03\u7528\uFF0C\u7EE7\u7EED\u4F7F\u7528\u6709\u5C01\u53F7\u98CE\u9669\uFF09\uFF0C\u53EA\u505A\u7B7E\u5230\u4E0E\u79EF\u5206\u67E5\u770B\u3002",
  autoCheckin: "\u81EA\u52A8\u7B7E\u5230",
  autoCheckinHint: "\u9ED8\u8BA4\u5173\u95ED\u3002\u5F00\u542F\u540E\u6BCF 8 \u5C0F\u65F6\u68C0\u67E5\u4E00\u6B21\uFF0C\u5F53\u5929\u7B7E\u5B8C\u5C31\u4E0D\u518D\u8BF7\u6C42\u4E0A\u6E38\u3002",
  loading: "\u8BFB\u53D6\u4E2D\u2026",
  empty: "\u8FD8\u6CA1\u6709\u914D\u7F6E\u4EFB\u4F55\u5E73\u53F0",
  errorTitle: "\u8BFB\u53D6\u5931\u8D25",
  settingsTitle: "\u8BBE\u7F6E",
  noCredentials: "\u672A\u914D\u7F6E\u51ED\u636E",
  login: "\u767B\u5F55",
  relogin: "\u91CD\u65B0\u767B\u5F55",
  loginFromLocal: "\u5DF2\u4ECE\u672C\u5730\u5BA2\u6237\u7AEF\u8BFB\u53D6\u767B\u5F55\u6001",
  loginLocalFailed: "\u672C\u5730\u5BA2\u6237\u7AEF\u767B\u5F55\u6001\u8BFB\u53D6\u5931\u8D25\uFF0C\u8BF7\u7C98\u8D34\u4EE4\u724C",
  loginHintReclient: "\u672C\u5730\u4E0E\u7C98\u8D34\u5747\u672A\u83B7\u53D6\u5230\u767B\u5F55\u6001\uFF1A\u8BF7\u5728\u5BA2\u6237\u7AEF\u5185\u91CD\u65B0\u767B\u5F55\u540E\u518D\u8BD5",
  authOpenPage: "\u6253\u5F00\u9875\u9762",
  authSubmit: "\u63D0\u4EA4",
  authCancel: "\u53D6\u6D88",
  authPlaceholder: "\u7C98\u8D34\u4EE4\u724C\u6216\u56DE\u8C03\u7801",
  configureHint: "\u4F18\u5148\u8BFB\u53D6\u672C\u5730\u5BA2\u6237\u7AEF\u767B\u5F55\u6001\uFF1B\u6CA1\u6709\u5219\u8D70\u6D4F\u89C8\u5668\u6388\u6743\u3002",
  cleared: "\u51ED\u636E\u5DF2\u6E05\u9664",
  saved: "\u5DF2\u4FDD\u5B58",
  checkinDone: "\u7B7E\u5230\u5B8C\u6210",
  rowClaimed: "\u5DF2\u9886\u53D6",
  rowAlready: "\u4ECA\u65E5\u5DF2\u7B7E",
  rowDevice: "\u8BBE\u5907\u4ECA\u65E5\u5DF2\u7528\u5B8C",
  rowDisabled: "\u8BE5\u5E73\u53F0\u4E0D\u652F\u6301\u7B7E\u5230",
  rowFailed: "\u5931\u8D25",
  rowRestricted: "\u8D26\u53F7\u53D7\u9650",
  restrictionUntil: "\u9884\u8BA1\u89E3\u9664",
  restrictionHint: "\u4E0A\u6E38\u5224\u5B9A\u4E3A\u5F02\u5E38\u8C03\u7528\uFF0C\u8D26\u53F7\u5DF2\u88AB\u4E34\u65F6\u9650\u5236\uFF0C\u5DF2\u6682\u505C\u8BF7\u6C42\uFF1B\u5230\u671F\u540E\u81EA\u52A8\u6062\u590D\u3002\u671F\u95F4\u53CD\u590D\u91CD\u8BD5\u6216\u6362\u8BBE\u5907\u767B\u5F55\u53EA\u4F1A\u5EF6\u957F\u9650\u5236\u3002"
};
var en = {
  panel: "Check-in & Usage",
  title: "Check-in & Usage",
  subtitle: "One place to check in, watch credits and use each platform model",
  refresh: "Refresh",
  reloadPlugin: "Reload plugin",
  reloadPluginHint: "Reload the plugin UI to apply the latest code (Host index.js changes still need a DSH restart)",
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
  checkinStatusUrl: "Check-in status URL",
  checkinClaimUrl: "Check-in claim URL",
  usageUrl: "Credits URL",
  checkinUnavailable: "Check in from the app",
  authMethod: "How to get the token",
  methodLocal: "Local client",
  methodAuthorize: "Browser authorization",
  statusReady: "Configured",
  statusUnconfigured: "Not configured",
  source: "Source",
  credits: "Credits",
  quotaLabel: "Plan quota",
  balanceLabel: "Account balance",
  percentLabel: "Quota left",
  dockCredits: "Total credits",
  dockFailed: "Failed to read credits",
  dockLoading: "Loading credits\u2026",
  dockNoPlatform: "Current model",
  checkedIn: "Checked in today",
  notCheckedIn: "Not checked in today",
  checkinSupported: "Check-in supported",
  modelSupported: "Model access",
  groupModel: "Model access",
  groupModelHint: "These platforms register as DSH models and also support check-in and credits.",
  groupCheckinOnly: "Check-in & credits only",
  groupCheckinOnlyHint: "These platforms do not offer model access (the vendors restrict non-client calls and risk account bans); check-in and credits only.",
  autoCheckin: "Automatic check-in",
  autoCheckinHint: "Off by default. When on, checks every 8 hours and stops calling upstream once today is done.",
  loading: "Loading\u2026",
  empty: "No platform configured yet",
  errorTitle: "Failed to load",
  settingsTitle: "Settings",
  noCredentials: "No credential",
  login: "Sign in",
  relogin: "Sign in again",
  loginFromLocal: "Logged in from the local client",
  loginLocalFailed: "Local client login could not be read; paste a token",
  loginHintReclient: "Neither local nor pasted login worked: sign in again in the client app",
  authOpenPage: "Open page",
  authSubmit: "Submit",
  authCancel: "Cancel",
  authPlaceholder: "Paste the token or callback code",
  configureHint: "Local client login first, then browser authorization.",
  cleared: "Credential cleared",
  saved: "Saved",
  checkinDone: "Check-in finished",
  rowClaimed: "Claimed",
  rowAlready: "Already checked in",
  rowDevice: "Device quota used for today",
  rowDisabled: "This platform has no check-in",
  rowFailed: "Failed",
  rowRestricted: "Account restricted",
  restrictionUntil: "lifts around",
  restrictionHint: "The upstream flagged this account as abnormal traffic and temporarily restricted it. Requests are paused until it lifts; retrying or switching devices only makes it worse."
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
.mst-tirc__btn--sm { padding: 3px 9px; font-size: 11px; border-radius: 5px; }
.mst-tirc__btn--ghost { border-color: transparent; color: var(--mst-muted); padding-left: 6px; padding-right: 6px; }
.mst-tirc__btn--ghost:hover:not(:disabled) { color: var(--mst-warn); background: transparent; }

.mst-tirc__list { display: flex; flex-direction: column; gap: 10px; }

/* \u5206\u7EC4\uFF1A\u53EF\u7528\u6A21\u578B\u7684\u5728\u4E0A\uFF0C\u7EAF\u7B7E\u5230\u7684\u5728\u4E0B\uFF1B\u6807\u9898\u6761\u672C\u8EAB\u4E0D\u5360\u5361\u7247\u6837\u5F0F\u3002 */
.mst-tirc__group { display: flex; flex-direction: column; gap: 2px; }
.mst-tirc__group--checkin { margin-top: 4px; padding-top: 6px; border-top: 1px dashed var(--mst-line); }
.mst-tirc__groupTitle { font-weight: 600; font-size: 13px; }
.mst-tirc__group--model .mst-tirc__groupTitle { color: var(--mst-accent); }
.mst-tirc__group--checkin .mst-tirc__groupTitle { color: var(--mst-muted); }
.mst-tirc__groupHint { color: var(--mst-muted); font-size: 12px; margin: 0 0 4px; }

/* \u6BCF\u4E2A\u5E73\u53F0\u4E00\u5F20\u5361\u7247\uFF1A\u6B63\u6587\u5168\u5BBD\uFF0C\u64CD\u4F5C\u7EDF\u4E00\u6536\u5728\u5E95\u90E8\u4E00\u884C\u3002 */
.mst-tirc__row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 13px;
  border: 1px solid var(--mst-line);
  border-radius: 10px;
  background: var(--mst-bg-subtle);
}
.mst-tirc__rowhead { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.mst-tirc__name { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-weight: 600; font-size: 14px; min-width: 0; }
.mst-tirc__desc { color: var(--mst-muted); margin: 0; font-size: 12px; }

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

.mst-tirc__amount { display: flex; align-items: baseline; gap: 4px; flex: none; }
.mst-tirc__amountValue { font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; }
.mst-tirc__amountUnit { font-size: 11px; color: var(--mst-muted); }
.mst-tirc__notes { display: flex; flex-wrap: wrap; gap: 2px 12px; font-size: 11px; color: var(--mst-muted); font-variant-numeric: tabular-nums; }

.mst-tirc__auth { display: flex; flex-direction: column; gap: 6px; }
.mst-tirc__authNotice { font-size: 12px; color: var(--mst-muted); }
.mst-tirc__authPrompt { display: flex; gap: 6px; align-items: center; }
.mst-tirc__authResult { font-size: 12px; color: var(--mst-warn); }
.mst-tirc__linkBtn {
  border: none;
  background: none;
  padding: 0 0 0 6px;
  color: var(--mst-accent);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  text-decoration: underline;
}

.mst-tirc__editor { display: flex; flex-direction: column; gap: 10px; margin-top: 2px; }
.mst-tirc__field { display: flex; flex-direction: column; gap: 4px; }
.mst-tirc__fieldLabel { font-size: 11px; color: var(--mst-muted); }
.mst-tirc__controls { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.mst-tirc__method { display: flex; align-items: center; gap: 6px; }
.mst-tirc__rowActions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-left: auto; }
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
.mst-tirc__dangerZone {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px dashed var(--mst-line);
}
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
var PLUGIN_ID = "mst-tira-checkin-usage";
var _reactReady = Boolean(useReact);

    return module.exports;
  },
});
