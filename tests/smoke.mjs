// ============================================================
// llm-free-stack 冒烟测试 — re-export / 工厂 / 组合行为(mock HTTP)
// ============================================================
import assert from "node:assert";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const S = await import("../dist/esm/index.js");
const { createAgentStack, LLMShield, Compactor, withCompaction, validatePairing, classifyHttpError } = S;

let passed = 0;
const ok = (name, cond, detail) => {
  if (!cond) { console.error(`  ✗ ${name}${detail ? " — " + detail : ""}`); process.exitCode = 1; }
  else { passed++; console.log(`  ✓ ${name}`); }
};

// ---- re-export 完整性 ----
{
  ok("X1 两包核心导出齐全", typeof LLMShield === "function" && typeof Compactor === "function" && typeof withCompaction === "function");
  ok("X2 工具级导出也可用", typeof validatePairing === "function" && typeof classifyHttpError === "function");
  ok("X3 ErrorClass 枚举在", S.ErrorClass && S.ErrorClass.RateLimited === "rate_limited");
}

// ---- 工厂 + mock HTTP 端到端 ----
{
  let reqCount = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      reqCount++;
      // 模拟真实窗口: 按 messages 的 token 口径(chars/4)判定, 与 compactor 一致
      let tok = 0;
      try { tok = Math.ceil(JSON.stringify(JSON.parse(body).messages).length / 4); } catch { tok = 0; }
      if (tok > 6000) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "This model's maximum context length is 6000 tokens. Please reduce the length of the messages." } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        choices: [{ message: { content: `ok#${reqCount}` }, finish_reason: "stop" }],
        usage: { prompt_tokens: 50, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 0 } },
      }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const stack = createAgentStack({
    providers: [
      { name: "mock-a", apiBase: base, apiKey: "x", model: "m-a", priority: 1, dailyBudget: 100000 },
    ],
    resilience: { retry: { maxRetries: 0, baseDelayMs: 10, maxDelayMs: 50 } },
    compactor: {
      windowTokens: 6000, maxResponseReserve: 400, minCompactIntervalMs: 0,
      storeDir: mkdtempSync(join(tmpdir(), "lfs-")), sessionKey: "smoke",
    },
  });

  ok("F1 工厂返回三件套", stack.shield instanceof LLMShield && stack.compactor instanceof Compactor && typeof stack.chat === "function");

  // 大历史: 首次请求即硬触发预压缩(maybeCompact) → 直接 200
  const messages = [{ role: "system", content: "sys" }];
  for (let t = 0; t < 10; t++) {
    messages.push({ role: "user", content: `第 ${t} 轮: ` + "h".repeat(2200) });
    messages.push({ role: "assistant", content: `完成 ${t}` });
  }
  messages.push({ role: "user", content: "最终问题" });

  const r1 = await stack.chat({ messages, max_tokens: 100 });
  ok("F2 大历史预压缩后请求成功", r1.text.includes("ok#"));
  ok("F3 附带 compacted 结果", Boolean(r1.compacted && r1.compacted.compacted));
  ok("F4 配对校验通过", validatePairing(messages).ok); // 原数组未被破坏

  // 溢出链: 构造 compacted=false 的路径? 直接测小消息正常调用
  const r2 = await stack.chat({ messages: [{ role: "user", content: "hi" }], max_tokens: 50 });
  ok("F5 小消息直通(不压缩)", r2.text.includes("ok#") && !r2.compacted);

  // 聚合观测
  const st = stack.getStatus();
  ok("F6 聚合观测: 分流池", st.routing.length === 1 && st.routing[0].name === "mock-a");
  ok("F7 聚合观测: 压缩器", st.compaction.sessions.length === 1);
  stack.flush();
  server.close();
}

console.log(`\nllm-free-stack: ${passed} 断言通过${process.exitCode ? "(有失败)" : ""}`);
