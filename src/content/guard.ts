/**
 * document_start content-script guard.
 *
 * This file is a classic script entry and must stay free of static imports:
 * the main bundle is a separate `content_main.js` entry, fetched on the first
 * trigger (activate, ask-selection, a qualifying text selection, or an
 * auto-current-site rule) and executed exactly once per document. The guard
 * stays intentionally small: it only decides *when* to load the bundle and
 * replays the trigger that caused the load.
 */

type MainModule = { runContentMain(): void };
type Loader = (url: string) => Promise<MainModule>;

interface MainHook {
  askSelection?(): void;
  translatePage?(): Promise<void>;
  showSelectionBubble?(): void;
  isActive?(): boolean;
}

interface GuardGlobal {
  __ilmtGuard?: boolean;
  /** Set when the loader was triggered by an `activate` message. */
  __ilmtPendingActivate?: boolean;
  /** Set when the first trigger was ask-selection, before the main bundle loads. */
  __ilmtPendingAskSelection?: boolean;
  /** Set when a mouseup selection should open the bubble after loading. */
  __ilmtPendingBubble?: boolean;
  /** Test/host seam; production falls back to the native dynamic import. */
  __ilmtImport?: Loader;
  __ilmtMain?: MainHook;
  /** Test seam: lets a fresh module instance drop the previous guard's listener. */
  __ilmtMouseupHandler?: (event: MouseEvent) => void;
}

const scope = globalThis as typeof globalThis & GuardGlobal;
const MIN_SELECTION_LENGTH = 2;
let loadPromise: Promise<void> | null = null;

function dispatchPending(): void {
  const main = scope.__ilmtMain;
  if (scope.__ilmtPendingAskSelection) {
    scope.__ilmtPendingAskSelection = false;
    call(() => main?.askSelection?.());
  }
  if (scope.__ilmtPendingActivate) {
    scope.__ilmtPendingActivate = false;
    call(() => void main?.translatePage?.());
  }
  if (scope.__ilmtPendingBubble) {
    scope.__ilmtPendingBubble = false;
    call(() => main?.showSelectionBubble?.());
  }
}

function call(fn: () => void): void {
  try {
    fn();
  } catch (error) {
    console.error("[ilmt] failed to dispatch pending action", error);
  }
}

function startMain(): Promise<void> {
  const load: Loader =
    scope.__ilmtImport ?? ((url: string) => import(/* @vite-ignore */ url));
  return load(chrome.runtime.getURL("content_main.js")).then((mod) => {
    mod.runContentMain();
  });
}

/** True while this document's copy of the extension still owns a live context. */
function contextAlive(): boolean {
  try {
    return Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
}

/**
 * A reloaded or removed extension leaves the old content script behind: every
 * `chrome.*` call then throws `Error: Extension context invalidated.`, and
 * `getURL` does it synchronously. Nothing can be loaded until the document is
 * reloaded, so drop the listener rather than throwing from every mouseup.
 */
function stopOnDeadContext(): void {
  detachMouseUp();
  console.warn("[ilmt] extension context invalidated; reload the page to keep using it");
}

function handleStartFailure(error: unknown): void {
  if (!contextAlive()) {
    stopOnDeadContext();
    return;
  }
  console.error("[ilmt] failed to start content main", error);
  loadPromise = null;
  scope.__ilmtGuard = false;
}

/**
 * Load the main bundle at most once, then replay whichever trigger asked for it.
 * A synchronous throw (`getURL` on a dead context) must become a rejection here:
 * otherwise it escapes the DOM event listener uncaught.
 */
function ensureMain(): Promise<void> {
  if (!loadPromise) {
    scope.__ilmtGuard = true;
    loadPromise = Promise.resolve()
      .then(startMain)
      .catch(handleStartFailure);
  }
  return loadPromise.then(dispatchPending);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Popup host probe: answers only when this document really has the guard,
  // so the popup can tell "no content script" apart from "feature removed".
  if (message?.type === "ilmt-probe") {
    if (sender?.id === chrome.runtime.id) {
      let active = false;
      try {
        active = Boolean(scope.__ilmtMain?.isActive?.());
      } catch {
        active = false;
      }
      sendResponse({ ok: true, active });
    }
    return;
  }
  if (scope.__ilmtGuard) return;
  if (message?.type !== "activate" && message?.type !== "ask-selection") return;
  if (sender?.id !== chrome.runtime.id) return;

  if (message.type === "ask-selection") scope.__ilmtPendingAskSelection = true;
  else scope.__ilmtPendingActivate = true;
  void ensureMain();
});

/** No main bundle yet: a real, non-editable selection loads it so the bubble can show. */
function handleGuardMouseUp(): void {
  if (scope.__ilmtGuard) return;
  const selection = window.getSelection();
  const text = selection?.toString().trim() ?? "";
  if (text.length < MIN_SELECTION_LENGTH || !selection) return;

  const node = selection.anchorNode;
  const el = node instanceof Element ? node : node?.parentElement;
  if (el?.closest("input, textarea, [contenteditable]")) return;

  scope.__ilmtPendingBubble = true;
  void ensureMain();
}

function detachMouseUp(): void {
  const previous = scope.__ilmtMouseupHandler;
  if (previous) document.removeEventListener("mouseup", previous);
  scope.__ilmtMouseupHandler = undefined;
}

function bindMouseUp(): void {
  detachMouseUp();
  document.addEventListener("mouseup", handleGuardMouseUp);
  scope.__ilmtMouseupHandler = handleGuardMouseUp;
}

/** Spec §8.1 `auto-current-site`: translate after load unless the host is opted out. */
function startAuto(): void {
  try {
    const stored = chrome.storage.local.get("settings");
    void Promise.resolve(stored)
      .then((items) => {
        const settings = (items as { settings?: Record<string, unknown> })?.settings;
        const host = location.hostname.toLowerCase();
        const rules = settings?.siteRules as Record<string, string> | undefined;
        // A blanket rule beats the global mode in both directions; an empty
        // hostname is not a site and can never match an empty stored key.
        // Exact host first, then parent domains (a.b.example.com -> example.com);
        // keep this in sync with resolveSiteRule in shared/storage.ts.
        let rule: string | undefined;
        if (host && rules) {
          let candidate = host;
          for (;;) {
            if (rules[candidate] === "auto" || rules[candidate] === "never") {
              rule = rules[candidate];
              break;
            }
            const dot = candidate.indexOf(".");
            if (dot <= 0) break;
            const next = candidate.slice(dot + 1);
            if (!next.includes(".")) break;
            candidate = next;
          }
        }
        if (rule === "never") return;
        const auto =
          rule === "auto" ||
          settings?.triggerMode === "auto-current-site" ||
          settings?.triggerMode === "auto";
        if (!auto) return;
        if (document.readyState === "loading") {
          document.addEventListener(
            "DOMContentLoaded",
            () => {
              scope.__ilmtPendingActivate = true;
              void ensureMain();
            },
            { once: true },
          );
        } else {
          scope.__ilmtPendingActivate = true;
          void ensureMain();
        }
      })
      .catch(() => {
        // Unreadable storage: behave like triggerMode "shortcut".
      });
  } catch {
    // No storage surface (tests / restricted pages): shortcut-only.
  }
}

bindMouseUp();
startAuto();

// Module marker for TypeScript; the emitted guard stays a classic script.
export {};
