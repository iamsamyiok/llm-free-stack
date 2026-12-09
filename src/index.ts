// ============================================================
// llm-free-stack — 免费档 LLM Agent 全家桶(一行安装, 预桥接)
// llm-resilience(分流/限速/配额) + llm-compactor(上下文自适应压缩)
// ============================================================

import { LLMShield } from "llm-resilience";
import { Compactor, withCompaction } from "llm-compactor";
import type { ResilienceConfig, ProviderConfig, ChatResponse } from "llm-resilience";
import type {
  ChatMessage,
  CompactorConfig,
  CompactResult,
  CompactorEvent,
  CompactorStatus,
} from "llm-compactor";

// ---- 完整 re-export: 进阶用户可当两个包的直接替代 ----
export * from "llm-resilience";
export * from "llm-compactor";

export type {
  ResilienceConfig,
  ProviderConfig,
  ChatResponse,
  ChatMessage,
  CompactorConfig,
  CompactResult,
  CompactorEvent,
  CompactorStatus,
};

// ---- 工厂配置 ----

export interface StackConfig {
  /** 供应商池(必填, 透传给 LLMShield) */
  providers: ProviderConfig[];
  /** llm-resilience 其余配置(retry/breaker/budget/degradation/onEvent) */
  resilience?: Omit<ResilienceConfig, "providers">;
  /** llm-compactor 配置(shield 会自动注入作为摘要通道, 无需再填) */
  compactor?: Omit<CompactorConfig, "shield">;
  /** 压缩感知用的模型窗口; 未填时自动取 providers 里优先级最高的 model 查注册表 */
  model?: string;
}

export interface AgentStack {
  /** 分流 shield(已挂压缩包装) */
  shield: LLMShield;
  /** 压缩器(shield 已注入为摘要通道) */
  compactor: Compactor;
  /**
   * 一行调用: 自动 软/硬触发压缩 → 分流请求 → ContextOverflow 时压缩重试一次
   * 返回附 compacted?(请求前预压缩)与 overflowCompacted?(溢出后压缩重试)
   */
  chat(req: { messages: ChatMessage[] } & Record<string, unknown>): Promise<
    ChatResponse & { compacted?: CompactResult; overflowCompacted?: boolean }
  >;
  /** 聚合观测: 分流池状态 + 压缩器状态 */
  getStatus(): { routing: ReturnType<LLMShield["getStatus"]>; compaction: CompactorStatus };
  /** 手动持久化(分流预算 + evict 索引) */
  flush(): void;
}

/**
 * 一行创建"分流+压缩"预桥接全家桶:
 *
 *   const stack = createAgentStack({ providers: [...] });
 *   const r = await stack.chat({ messages: [...] });
 *
 * - 限速/配额/熔断/降级链: llm-resilience 自动处理
 * - 上下文 70%/85%/溢出三级压缩: llm-compactor 自动处理
 * - 溢出 → 压缩 → 同模型重试(不切大窗), 全部内置
 */
export function createAgentStack(config: StackConfig): AgentStack {
  const byPriority = [...config.providers].sort((a, b) => (a.priority ?? 5) - (b.priority ?? 5));
  const model = config.model ?? byPriority[0]?.model;

  // 1. 分流 shield
  const shield = new LLMShield({
    providers: config.providers,
    ...(config.resilience || {}),
  });

  // 2. 压缩器(shield 注入为摘要通道——摘要请求走同一条分流链, 摘要挂了也自动降级)
  const compactor = new Compactor({
    ...(config.compactor || {}),
    model,
    shield,
  } as CompactorConfig);

  // 3. 桥接: shield.chat 挂压缩包装(withCompaction 内部先 bind 原方法再覆盖, 无递归)
  //    两包 ChatMessage.role 类型宽严不同(string vs 字面量联合), 结构上兼容(运行时透传), 此处断言桥接
  withCompaction(
    shield as unknown as { chat: (req: { messages: unknown[] }) => Promise<any> },
    compactor
  );

  return {
    shield,
    compactor,
    chat: ((req: { messages: ChatMessage[] } & Record<string, unknown>) =>
      (shield as any).chat(req)) as AgentStack["chat"],
    getStatus() {
      return {
        routing: shield.getStatus(),
        compaction: compactor.getStatus(),
      };
    },
    flush() {
      shield.flush();
      compactor.flush();
    },
  };
}
