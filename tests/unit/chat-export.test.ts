import { describe, expect, it } from "vitest";
import { exportChatFilename, formatSessionMarkdown } from "../../src/shared/chat-export";
import { localDay } from "../../src/shared/learning-storage";
import type { Session } from "../../src/shared/types";

const NOW = new Date(2026, 11, 15, 9, 5).getTime();

function session(over: Partial<Session> = {}): Session {
  return {
    id: "s_1",
    tabId: 1,
    pageUrl: "https://example.test/article",
    pageTitle: "Example Article",
    createdAt: 1,
    messages: [
      { role: "user", content: "这句话什么意思？", quote: "line one\nline two", ts: 2 },
      { role: "assistant", content: "**这里是**解释。", ts: 3 },
    ],
    ...over,
  };
}

describe("formatSessionMarkdown", () => {
  it("renders title, source, export time, quotes, and both roles", () => {
    const markdown = formatSessionMarkdown(session(), NOW);
    expect(markdown).toContain("# Example Article");
    expect(markdown).toContain("来源：https://example.test/article");
    expect(markdown).toContain("导出时间：2026-12-15 09:05");
    expect(markdown).toContain("## 我");
    expect(markdown).toContain("> 引用：line one\n> line two");
    expect(markdown).toContain("这句话什么意思？");
    expect(markdown).toContain("## 助手");
    expect(markdown).toContain("**这里是**解释。");
    expect(markdown.endsWith("\n")).toBe(true);
  });

  it("falls back to a neutral title and omits an empty source", () => {
    const markdown = formatSessionMarkdown(
      session({ pageTitle: "  ", pageUrl: "", messages: [] }),
      NOW,
    );
    expect(markdown).toContain("# 翻译对话");
    expect(markdown).not.toContain("来源：");
  });
});

describe("exportChatFilename", () => {
  it("names the markdown by local day", () => {
    expect(exportChatFilename(NOW)).toBe(`ilmt-chat-${localDay(NOW)}.md`);
  });
});
