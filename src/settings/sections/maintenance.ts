import { resetPreferencesToDefaults } from "../../shared/storage";
import { TranslationCache } from "../../background/cache";
import { el, makeButton } from "../components";
import type { SectionHandle, SettingsContext } from "./types";

export function createMaintenanceSection(ctx: SettingsContext): SectionHandle {
  const element = el("div", "settings-section-content maintenance-section");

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
  const actions = el("div", "global-actions");
  const clearButton = makeButton("清空翻译缓存", "global-clear-cache");
  const message = el("span", "global-cache-message");
  message.hidden = true;
  actions.append(clearButton, message);
  element.append(copy, actions);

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
        await new TranslationCache("ilmt").clear();
        message.textContent = "已清空缓存";
        message.className = "global-cache-message success";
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
