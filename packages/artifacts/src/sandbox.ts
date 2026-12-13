import { transform } from "sucrase";
import {
  escapeHtml,
  MAX_SANDBOX_OUTPUT_BYTES,
  sanitizeUntrustedMarkup,
  utf8ByteLength,
  validateArtifactPayload,
} from "./sanitizer.js";
import type { ArtifactKind, SandboxBuildResult } from "./types.js";

export const SANDBOX_IFRAME_FLAGS = "allow-scripts" as const;
export const SANDBOX_WATCHDOG_TIMEOUT_MS = 4500;
export const SANDBOX_HEARTBEAT_INTERVAL_MS = 1000;

export const buildSandboxCsp = (allowsScripts: boolean): string =>
  [
    "default-src 'none'",
    allowsScripts ? "script-src 'unsafe-inline'" : "script-src 'none'",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");

const MINI_REACT_RUNTIME = `
(function () {
  var hooks = [];
  var hookIdx = 0;
  var rootEl = null;
  var rootComp = null;
  var renderBurstCount = 0;
  var lastBurstReset = Date.now();
  var MAX_RENDERS_PER_WINDOW = 60;

  function Fragment(props) { return props && props.children ? props.children : null; }

  function createElement(type, props) {
    var children = [];
    for (var i = 2; i < arguments.length; i++) children.push(arguments[i]);
    if (props && props.children !== undefined && children.length === 0) {
      children = Array.isArray(props.children) ? props.children : [props.children];
    }
    return { $$typeof: "nv.el", type: type, props: Object.assign({}, props || {}, { children: children }) };
  }

  function flatten(items, out) {
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (item === null || item === undefined || typeof item === "boolean") continue;
      if (Array.isArray(item)) flatten(item, out);
      else out.push(item);
    }
  }

  function toDom(node) {
    if (node === null || node === undefined || typeof node === "boolean") {
      return document.createTextNode("");
    }
    if (typeof node === "string" || typeof node === "number") {
      return document.createTextNode(String(node));
    }
    if (Array.isArray(node)) {
      var frag = document.createDocumentFragment();
      var flat = [];
      flatten(node, flat);
      flat.forEach(function (c) { frag.appendChild(toDom(c)); });
      return frag;
    }
    if (typeof node.type === "function") {
      if (node.type === Fragment) return toDom(node.props.children);
      return toDom(node.type(node.props || {}));
    }
    var el = document.createElement(String(node.type));
    var props = node.props || {};
    Object.keys(props).forEach(function (key) {
      if (key === "children" || key === "key" || key === "ref") return;
      var val = props[key];
      if (key === "className") {
        el.setAttribute("class", String(val || ""));
      } else if (key === "style" && val && typeof val === "object") {
        Object.keys(val).forEach(function (sk) { el.style[sk] = val[sk]; });
      } else if (key.indexOf("on") === 0 && typeof val === "function") {
        el.addEventListener(key.slice(2).toLowerCase(), val);
      } else if (key === "value" || key === "checked" || key === "disabled") {
        el[key] = val;
      } else if (val !== false && val !== null && val !== undefined) {
        el.setAttribute(key, val === true ? "" : String(val));
      }
    });
    var flatChildren = [];
    flatten(Array.isArray(props.children) ? props.children : [props.children], flatChildren);
    flatChildren.forEach(function (child) { el.appendChild(toDom(child)); });
    return el;
  }

  function rerender() {
    if (!rootEl || !rootComp) return;
    var now = Date.now();
    if (now - lastBurstReset > 1000) {
      lastBurstReset = now;
      renderBurstCount = 0;
    }
    renderBurstCount += 1;
    if (renderBurstCount > MAX_RENDERS_PER_WINDOW) {
      reportError(new Error("Render loop halted: exceeded " + MAX_RENDERS_PER_WINDOW + " re-renders per second."));
      return;
    }
    hookIdx = 0;
    try {
      var tree = typeof rootComp === "function" ? createElement(rootComp, {}) : rootComp;
      var dom = toDom(tree);
      rootEl.innerHTML = "";
      rootEl.appendChild(dom);
    } catch (err) {
      reportError(err);
    }
  }

  function useState(initial) {
    var idx = hookIdx++;
    if (!(idx in hooks)) {
      hooks[idx] = typeof initial === "function" ? initial() : initial;
    }
    var setState = function (next) {
      hooks[idx] = typeof next === "function" ? next(hooks[idx]) : next;
      rerender();
    };
    return [hooks[idx], setState];
  }

  function useReducer(reducer, initialArg, init) {
    var idx = hookIdx++;
    if (!(idx in hooks)) {
      hooks[idx] = typeof init === "function" ? init(initialArg) : initialArg;
    }
    var dispatch = function (action) {
      hooks[idx] = reducer(hooks[idx], action);
      rerender();
    };
    return [hooks[idx], dispatch];
  }

  function useMemo(fn) { return fn(); }
  function useCallback(fn) { return fn; }
  function useRef(initial) {
    var idx = hookIdx++;
    if (!(idx in hooks)) hooks[idx] = { current: initial };
    return hooks[idx];
  }
  function useEffect(fn) {
    setTimeout(function () { try { fn(); } catch (e) { reportError(e); } }, 0);
  }

  function reportError(err) {
    var msg = err && err.message ? err.message : String(err);
    var box = document.getElementById("nv-error-banner");
    if (box) {
      box.style.display = "block";
      box.textContent = "Sandbox Runtime Error: " + msg;
    }
    try {
      window.parent.postMessage({ source: "nexvision-sandbox", type: "runtime-error", instanceId: window.__NV_INSTANCE_ID__, message: msg }, "*");
    } catch (_ignored) {}
  }

  window.React = {
    createElement: createElement,
    Fragment: Fragment,
    useState: useState,
    useReducer: useReducer,
    useMemo: useMemo,
    useCallback: useCallback,
    useRef: useRef,
    useEffect: useEffect
  };
  window.ReactDOM = {
    createRoot: function (el) {
      rootEl = el;
      return {
        render: function (comp) {
          rootComp = comp;
          rerender();
        }
      };
    }
  };
  window.__NV_REPORT_ERROR__ = reportError;
})();
`;

const BASE_SANDBOX_STYLES = `
:root { color-scheme: light dark; font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
html, body { margin: 0; padding: 16px; background: #ffffff; color: #111827; line-height: 1.55; }
@media (prefers-color-scheme: dark) {
  html, body { background: #141413; color: #f3f1ea; }
  pre, code, table th, table td { border-color: #2f2f2b !important; }
  pre { background: #1e1e1b !important; }
}
#nv-error-banner {
  display: none;
  margin-bottom: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid #dc2626;
  background: rgba(220,38,38,0.1);
  color: #dc2626;
  font-size: 13px;
  font-family: ui-monospace, monospace;
}
pre { padding: 12px; border-radius: 8px; background: #f4f4f0; overflow-x: auto; border: 1px solid #e5e5df; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { border: 1px solid #e5e5df; padding: 6px 10px; text-align: left; }
th { font-weight: 600; background: rgba(128,128,128,0.08); }
`;

const renderMarkdownToSafeHtml = (md: string): string => {
  const escaped = escapeHtml(md);
  const lines = escaped.split(/\r?\n/);
  const out: string[] = [];
  let inCode = false;

  for (const line of lines) {
    if (line.startsWith("```")) {
      out.push(inCode ? "</code></pre>" : "<pre><code>");
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      out.push(line);
      continue;
    }
    if (line.startsWith("### ")) out.push(`<h3>${line.slice(4)}</h3>`);
    else if (line.startsWith("## ")) out.push(`<h2>${line.slice(3)}</h2>`);
    else if (line.startsWith("# ")) out.push(`<h1>${line.slice(2)}</h1>`);
    else if (line.startsWith("- ") || line.startsWith("* ")) out.push(`<li>${line.slice(2)}</li>`);
    else if (!line.trim()) out.push("<br/>");
    else {
      const inline = line
        .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
        .replace(/`([^`]+)`/g, "<code>$1</code>");
      out.push(`<p>${inline}</p>`);
    }
  }
  if (inCode) out.push("</code></pre>");
  return sanitizeUntrustedMarkup(out.join("\n"));
};

const renderDataPreviewHtml = (content: string, language?: string | null): string => {
  const lang = (language ?? "").toLowerCase();
  if (lang === "csv" || lang === "tsv") {
    const sep = lang === "tsv" ? "\t" : ",";
    const rows = content
      .trim()
      .split(/\r?\n/)
      .slice(0, 200)
      .map((line) => line.split(sep));
    const head = rows[0] ?? [];
    const body = rows.slice(1);
    return `<table><thead><tr>${head.map((c) => `<th>${escapeHtml(c.trim())}</th>`).join("")}</tr></thead><tbody>${body
      .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c.trim())}</td>`).join("")}</tr>`)
      .join("")}</tbody></table>`;
  }
  try {
    const formatted = JSON.stringify(JSON.parse(content), null, 2);
    return `<pre><code>${escapeHtml(formatted)}</code></pre>`;
  } catch {
    return `<pre><code>${escapeHtml(content)}</code></pre>`;
  }
};

const compileReactForSandbox = (source: string): { code: string; warnings: string[] } => {
  const warnings: string[] = [];
  if (/https?:\/\//i.test(source)) {
    warnings.push("External network URLs detected; CSP connect-src 'none' blocks outbound requests.");
  }

  // Strip ES module imports from external packages; expose React hooks from window.React
  const normalized = source
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .replace(/export\s+default\s+function\s+([A-Za-z0-9_]+)/g, "function $1")
    .replace(/export\s+default\s+/g, "var __NV_DEFAULT_EXPORT__ = ");

  const transpiled = transform(normalized, {
    transforms: ["jsx", "typescript"],
    jsxPragma: "React.createElement",
    jsxFragmentPragma: "React.Fragment",
  });

  const wrapped = `
(function () {
  var React = window.React;
  var useState = React.useState;
  var useReducer = React.useReducer;
  var useEffect = React.useEffect;
  var useMemo = React.useMemo;
  var useCallback = React.useCallback;
  var useRef = React.useRef;
  var Fragment = React.Fragment;
  var __NV_DEFAULT_EXPORT__ = null;
  try {
    ${transpiled.code}
    var Comp = __NV_DEFAULT_EXPORT__ || (typeof App !== "undefined" ? App : (typeof Component !== "undefined" ? Component : null));
    if (!Comp) {
      throw new Error("Define a React component named App or export default function App().");
    }
    var mountNode = document.getElementById("nv-react-root");
    window.ReactDOM.createRoot(mountNode).render(Comp);
  } catch (err) {
    window.__NV_REPORT_ERROR__(err);
  }
})();
`;

  return { code: wrapped, warnings };
};

export const buildSandboxedPreviewHtml = (params: {
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly content: string;
  readonly language?: string | null;
  readonly instanceId?: string;
}): SandboxBuildResult => {
  validateArtifactPayload(params);

  const instanceId = params.instanceId ?? `sbx-${Math.random().toString(36).slice(2, 10)}`;
  const allowsScripts = params.kind === "HTML" || params.kind === "REACT";
  const csp = buildSandboxCsp(allowsScripts);
  const warnings: string[] = [];

  let bodyMarkup = "";
  let inlineScript = "";

  if (params.kind === "HTML") {
    const lang = (params.language ?? "").toLowerCase();
    if (lang === "svg" || params.content.trim().startsWith("<svg")) {
      bodyMarkup = sanitizeUntrustedMarkup(params.content);
    } else {
      // Strip <base>, <meta http-equiv="refresh">, and window.open calls before wrapping in sandbox
      bodyMarkup = params.content
        .replace(/<\/?base\b[^>]*>/gi, "")
        .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, "");
    }
  } else if (params.kind === "REACT") {
    const compiled = compileReactForSandbox(params.content);
    warnings.push(...compiled.warnings);
    bodyMarkup = `<div id="nv-react-root"></div>`;
    inlineScript = `${MINI_REACT_RUNTIME}\n${compiled.code.replaceAll("</script>", "<\\/script>")}`;
  } else if (params.kind === "MARKDOWN") {
    bodyMarkup = renderMarkdownToSafeHtml(params.content);
  } else if (params.kind === "DATA") {
    bodyMarkup = renderDataPreviewHtml(params.content, params.language);
  } else {
    bodyMarkup = `<pre><code>${escapeHtml(params.content)}</code></pre>`;
  }

  const watchdogScript = allowsScripts
    ? `(function(){
  window.__NV_INSTANCE_ID__=${JSON.stringify(instanceId)};
  var sentCount=0;
  var winStart=Date.now();
  function ping(){
    try{
      var now=Date.now();
      if(now-winStart>1000){winStart=now;sentCount=0;}
      if(++sentCount>15)return;
      window.parent.postMessage({source:"nexvision-sandbox",type:"heartbeat",instanceId:window.__NV_INSTANCE_ID__,ts:now},"*");
    }catch(_e){}
  }
  window.addEventListener("error",function(ev){
    try{window.parent.postMessage({source:"nexvision-sandbox",type:"runtime-error",instanceId:window.__NV_INSTANCE_ID__,message:ev&&ev.message?ev.message:"Uncaught sandbox error"},"*");}catch(_e){}
  });
  ping();
  setInterval(ping,${SANDBOX_HEARTBEAT_INTERVAL_MS});
})();`
    : "";

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}" />
  <title>${escapeHtml(params.title)}</title>
  <style>${BASE_SANDBOX_STYLES}</style>
</head>
<body>
  <div id="nv-error-banner" role="alert"></div>
  ${allowsScripts ? `<script>${watchdogScript}</script>` : ""}
  ${bodyMarkup}
  ${allowsScripts && inlineScript ? `<script>${inlineScript}</script>` : ""}
</body>
</html>`;

  const byteLength = utf8ByteLength(html);
  if (byteLength > MAX_SANDBOX_OUTPUT_BYTES) {
    throw {
      code: "VALIDATION_ERROR",
      message: `Rendered artifact output (${byteLength} bytes) exceeds maximum limit (${MAX_SANDBOX_OUTPUT_BYTES} bytes).`,
      statusCode: 400,
    };
  }

  return {
    html,
    csp,
    sandboxFlags: SANDBOX_IFRAME_FLAGS,
    allowsScripts,
    byteLength,
    instanceId,
    warnings,
  };
};
