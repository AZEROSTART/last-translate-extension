/**
 * Local Markdown export for one side-panel conversation. Pure formatting so
 * the download path stays trivial and testable.
 */

import { localDay } from "./learning-storage";
import type { Session } from "./types";

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function localTimestamp(now: number): string {
  const date = new Date(now);
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  return `${date.getFullYear()}-${month}-${day} ${hours}:${minutes}`;
}

/** Render a session as Markdown: title, source, time, then each turn. */
export function formatSessionMarkdown(session: Session, now: number): string {
  const lines: string[] = [];
  lines.push(`# ${session.pageTitle?.trim() || "翻译对话"}`);
  if (session.pageUrl?.trim()) lines.push("", `来源：${session.pageUrl.trim()}`);
  lines.push(`导出时间：${localTimestamp(now)}`);

  for (const message of session.messages) {
    lines.push("", "---", "");
    lines.push(message.role === "user" ? "## 我" : "## 助手");
    if (message.quote?.trim()) {
      const quote = message.quote.trim().replace(/\r?\n/g, "\n> ");
      lines.push("", `> 引用：${quote}`);
    }
    lines.push("", message.content.trim());
  }
  return `${lines.join("\n")}\n`;
}

export function exportChatFilename(now: number): string {
  return `ilmt-chat-${localDay(now)}.md`;
}
