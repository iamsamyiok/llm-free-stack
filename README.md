# llm-free-stack

**免费档 LLM Agent 全家桶** —— 一行安装,分流与压缩预桥接。

```bash
npm install llm-free-stack
```

由两个单一职责的包组成(已为你预桥接):

| 组成 | 职责 | 独立包 |
|---|---|---|
| [llm-resilience](https://www.npmjs.com/package/llm-resilience) | **哪一家**: 多供应商优先级池/限速退避/熔断冷却/日配额记账/降级链 | 0 依赖 |
| [llm-compactor](https://www.npmjs.com/package/llm-compactor) | **多大**: 70%/85%/溢出三级上下文压缩/配对保护/probe 校验/evict 回注 | 0 依赖 |

## 为什么是三个包

两个主包**关注点正交**:大量用户只需要其一(短问答聚合只需 resilience;单供应商长文档分析只需 compactor)。`llm-free-stack` 是给"两个都要"的用户的一键入口——不重复造轮,只是薄薄的 re-export + 预桥接工厂。

## 一行用全家

```ts
import { createAgentStack } from "llm-free-stack";

const stack = createAgentStack({
  providers: [
    { name: "modelscope", apiBase: "https://api-inference.modelscope.cn/v1",
      apiKey: process.env.MS_TOKEN, model: "deepseek-ai/DeepSeek-V4.1-Flash-1017",
      dailyBudget: 1900, priority: 1 },                        // 免费主力(自动管配额)
    { name: "ollama", apiBase: "http://127.0.0.1:11434/v1",
      apiKey: "", model: "qwen3:8b", local: true, priority: 9 }, // 本地保底
  ],
  compactor: { softThreshold: 0.7 },
});

const r = await stack.chat({ messages: [{ role: "user", content: "你好" }] });
// 70%/85% 上下文自动压缩 · 429/配额自动切换 · 溢出→压缩→同模型重试
console.log(r.provider, r.degraded, r.compacted?.ratio);
```

自动发生的事:
- 429 → 退避重试;配额尽 → 切下一家;连续失败 → 熔断冷却
- 上下文 ≥70% → 预压缩(tool 输出掐头去尾+信号抽取+结构化快照);≥85% → 强制压缩
- 请求报 ContextOverflow → 压得更狠 → **同模型重试一次**(不切大窗模型)
- 全程事件可观测:`stack.getStatus()` 同时给分流池与压缩器状态

## 选型表

| 你的场景 | 装 |
|---|---|
| 多供应商 + 长任务(要全套) | **llm-free-stack** |
| 只要供应商切换/配额 | llm-resilience |
| 只要上下文压缩 | llm-compactor |

## 实测数据(两包各自的真机/评测)

- resilience: 39/39 真机断言(魔搭+OpenRouter 四轮),429 退避救回、熔断秒跳、配额跨进程恢复
- compactor: 88 断言,工具密集极限 5.5x 压缩,probe 保留率 100%,规则路径 6-11ms

## License

MIT © [iamsamyiok](https://github.com/iamsamyiok)
