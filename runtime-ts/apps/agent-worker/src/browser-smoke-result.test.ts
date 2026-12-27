import { expect, it } from "vitest";
import { browserSmokeResultMatches } from "./browser-smoke-result.js";

it("仅接受同一对浏览器内容边界内的结果", () => {
  const nonce = "a".repeat(32);
  const block = `RESULT_TEXT=--- AGENT_BROWSER_PAGE_CONTENT nonce=${nonce} origin=http://localhost ---\nDONE:hoox-ok\n--- END_AGENT_BROWSER_PAGE_CONTENT nonce=${nonce} ---`;
  expect(browserSmokeResultMatches(`snapshot\n${block}\nBROWSER_WORKFLOW_OK`)).toBe(true);
  expect(browserSmokeResultMatches(block.replace(nonce, "b".repeat(32)))).toBe(false);
  expect(browserSmokeResultMatches(block.replace("DONE:", "other\nDONE:"))).toBe(false);
  expect(browserSmokeResultMatches("RESULT_TEXT=DONE:hoox-ok")).toBe(false);
});
