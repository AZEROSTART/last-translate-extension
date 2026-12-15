import { resetPreferencesToDefaults } from "../../shared/storage";
import { localDay } from "../../shared/learning-storage";
import {
  exportPreferencesJson,
  parsePreferencesBackup,
  preferencesBackupFilename,
} from "../../shared/settings-backup";
import { TranslationCache } from "../../background/cache";
import { el, makeButton } from "../components";
import type { SectionHandle, SettingsContext } from "./types";

export function createMaintenanceSection(ctx: SettingsContext): SectionHandle {
  const element = el("div", "settings-section-content maintenance-section");
  const cache = new TranslationCache("ilmt");

  const backupCopy = el(
    "p",
    "settings-copy",
    "导出或导入偏好设置（翻译、学习、主题、站点规则）。文件只在本机生成和读取，不包含模型配置、API Key 或词库。",
  );
  const backupActions = el("div", "global-actions");
  const exportButton = makeButton("导出偏好设置", "global-export-settings");
  const importButton = makeButton("导入偏好设置", "global-import-settings");
  const importInput = el("input", "global-import-settings-input");
  importInput.type = "file";
  importInput.accept = ".json,application/json";
  importInput.hidden = true;
  const importMessage = el("span", "global-import-message");
  importMessage.setAttribute("role", "status");
  importMessage.hidden = true;
  backupActions.append(exportButton, importButton, importInput, importMessage);
  element.append(backupCopy, backupActions);

  exportButton.addEventListener("click", () => {
    const content = exportPreferencesJson(ctx.getSettings());
    const blob = new Blob([content], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = el("a");
    link.href = url;
    link.download = preferencesBackupFilename(localDay(Date.now()));
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  });

  const importErrors: Record<string, string> = {
    "too-large": "文件太大（最多 200 KB）",
    empty: "文件是空的",
    invalid: "不是有效的偏好设置文件",
  };
  importButton.addEventListener("click", () => importInput.click());
  importInput.addEventListener("change", () => {
    const file = importInput.files?.[0];
    if (!file) return;
    void (async () => {
      importButton.disabled = true;
      importMessage.hidden = false;
      importMessage.textContent = "导入中…";
      importMessage.className = "global-import-message";
      try {
        const parsed = parsePreferencesBackup(await file.text());
        if (!parsed.ok) {
          importMessage.textContent = importErrors[parsed.error] ?? "导入失败";
          importMessage.className = "global-import-message error";
          return;
        }
        await ctx.savePatch(parsed.patch);
        importMessage.textContent = "已导入偏好设置";
        importMessage.className = "global-import-message success";
      } catch {
        importMessage.textContent = "导入失败";
        importMessage.className = "global-import-message error";
      } finally {
        importInput.value = "";
        importButton.disabled = false;
      }
    })();
  });

  const resetCopy = el(
    "p",
    "settings-copy",
    "恢复默认设置会重置翻译、学习与界面偏好，以及站点规则；模型配置、API Key 和词库都会保留。",
  );
  const resetActions = el("div", "global-actions");
  const resetButton = makeButton("恢复默认设置", "global-reset-settings");
  const resetMessage = el("span", "global-reset-message");
  resetMessage.hidden = true;
  resetActions.append(resetButton, resetMessage);
  element.append(resetCopy, resetActions);

  let resetArmed = false;
  let defaultArmTimer: ReturnType<typeof setTimeout> | null = null;
  function resetDefaultArm(): void {
    resetArmed = false;
    resetButton.textContent = "恢复默认设置";
    resetButton.classList.remove("danger");
    if (defaultArmTimer !== null) {
      clearTimeout(defaultArmTimer);
      defaultArmTimer = null;
    }
  }
  resetButton.addEventListener("click", () => {
    if (!resetArmed) {
      resetArmed = true;
      resetButton.textContent = "确认恢复默认";
      resetButton.classList.add("danger");
      defaultArmTimer = setTimeout(resetDefaultArm, 4000);
      return;
    }
    resetDefaultArm();
    void (async () => {
      resetButton.disabled = true;
      resetMessage.hidden = false;
      resetMessage.textContent = "恢复中…";
      resetMessage.className = "global-reset-message";
      try {
        await ctx.savePatch(resetPreferencesToDefaults(ctx.getSettings()));
        resetMessage.textContent = "已恢复默认设置";
        resetMessage.className = "global-reset-message success";
      } catch {
        resetMessage.textContent = "恢复失败";
        resetMessage.className = "global-reset-message error";
      } finally {
        resetButton.disabled = false;
      }
    })();
  });

  const copy = el(
    "p",
    "settings-copy",
    "清空本地翻译缓存。模型配置和提示词不会受影响。",
  );
  const cacheStats = el("p", "global-cache-stats", "本地缓存：读取中…");
  const actions = el("div", "global-actions");
  const clearButton = makeButton("清空翻译缓存", "global-clear-cache");
  const message = el("span", "global-cache-message");
  message.hidden = true;
  actions.append(clearButton, message);
  element.append(copy, cacheStats, actions);

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  async function refreshCacheStats(): Promise<void> {
    try {
      const { count, bytes } = await cache.stats();
      cacheStats.textContent = `本地缓存：${count} 条 · ${formatBytes(bytes)}`;
    } catch {
      cacheStats.textContent = "本地缓存：无法读取";
    }
  }
  void refreshCacheStats();

  let armed = false;
  let resetTimer: ReturnType<typeof setTimeout> | null = null;

  function resetArm(): void {
    armed = false;
    clearButton.textContent = "清空翻译缓存";
    clearButton.classList.remove("danger");
    if (resetTimer !== null) {
      clearTimeout(resetTimer);
      resetTimer = null;
    }
  }

  clearButton.addEventListener("click", () => {
    if (!armed) {
      armed = true;
      clearButton.textContent = "确认清空缓存";
      clearButton.classList.add("danger");
      resetTimer = setTimeout(resetArm, 4000);
      return;
    }

    resetArm();
    void (async () => {
      clearButton.disabled = true;
      message.hidden = false;
      message.textContent = "清空中…";
      message.className = "global-cache-message";
      try {
        await cache.clear();
        message.textContent = "已清空缓存";
        message.className = "global-cache-message success";
        await refreshCacheStats();
      } catch {
        message.textContent = "清空失败";
        message.className = "global-cache-message error";
      } finally {
        clearButton.disabled = false;
      }
    })();
  });

  return {
    id: "maintenance",
    element,
    summary: () => "清理缓存 · 恢复默认",
    update: () => {},
  };
}
