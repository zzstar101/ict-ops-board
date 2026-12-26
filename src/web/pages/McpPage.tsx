import { Cpu } from 'kubai-icons-react';
import { Check } from 'kubai-icons-react/line';
import { useState } from 'react';
import { FloatingNavIsland } from '../components/FloatingNavIsland.tsx';
import { Footer } from '../components/Footer.tsx';
import { Button } from '../components/primitives/button.tsx';
import { MCP_FALLBACK_ENDPOINT, MCP_TOOLS, mcpEndpointUrl } from '../lib/mcp.ts';
import { toast } from '../lib/toast.ts';

export function McpPage() {
  const endpoint = mcpEndpointUrl();
  const [copied, setCopied] = useState<string | null>(null);

  const claudeCmd = `claude mcp add --transport http ict-ops-board ${endpoint}`;
  const jsonConfig = JSON.stringify(
    {
      mcpServers: {
        'ict-ops-board': {
          url: endpoint,
        },
      },
    },
    null,
    2,
  );

  const copy = async (id: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      toast.success(`已复制${label}`, text.length > 72 ? `${text.slice(0, 72)}…` : text);
      setTimeout(() => setCopied((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      toast.error('复制失败', '请手动选中代码复制');
    }
  };

  return (
    <div className="flex min-h-dvh flex-col">
      <title>MCP 接入 - ICT 算子赛实时看板</title>
      <FloatingNavIsland standalone standaloneTitle="公开 MCP 接口" />

      <main className="mx-auto w-full max-w-[1120px] flex-1 space-y-5 px-3 py-6 sm:px-5 sm:py-8">
        <section className="sb-surface p-5 sm:p-6">
          <div data-kubai-trigger="" className="flex items-start gap-3">
            <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-[12px] border border-[var(--border)] bg-[var(--background)]">
              <Cpu size={22} variant="soft" color="#f5b82e" trigger="parent" />
            </span>
            <div className="min-w-0">
              <h1 className="text-[20px] font-semibold text-[var(--ink)] sm:text-[24px]">
                用 AI 直接查询 ICT 算子赛实时榜单
              </h1>
              <p className="mt-2 max-w-3xl text-[13.5px] leading-relaxed text-[var(--ink-2)]">
                公开只读、免 API Key 的 Streamable HTTP MCP 服务，适用于 Claude Code、Codex、Cursor 等客户端。支持查询总榜、全部 Ascend C 算子单题榜（兼容第一批反推 <span className="num text-[var(--ink)]">est_hid</span> 与第二批 10→50 分批公开用例）、全场最优 <span className="num text-[var(--ink)]">tbest</span>、今日提交配额消耗及队伍逐题提分空间诊断。
              </p>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <code className="num rounded-[10px] border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 text-[12.5px] text-[var(--ink)]">
              {endpoint}
            </code>
            <Button variant="primary" size="sm" onClick={() => copy('url', endpoint, 'MCP 端点地址')}>
              {copied === 'url' && <Check size={14} strokeWidth={2.2} trigger="none" />}
              <span>{copied === 'url' ? '已复制' : '复制端点地址'}</span>
            </Button>
          </div>

          {endpoint !== MCP_FALLBACK_ENDPOINT && endpoint.includes('ict.nerv-base.com') && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-[var(--ink-3)]">
              <span>若非浏览器客户端触发自定义域 WAF，可改用直连备用端点：</span>
              <code className="num rounded-[7px] border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] text-[var(--ink-2)]">
                {MCP_FALLBACK_ENDPOINT}
              </code>
              <Button variant="default" size="xs" onClick={() => copy('fallback', MCP_FALLBACK_ENDPOINT, '备用端点')}>
                {copied === 'fallback' ? '已复制' : '复制备用地址'}
              </Button>
            </div>
          )}
        </section>

        <section className="grid gap-4 md:grid-cols-2">
          <div className="sb-surface p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-[var(--ink)]">Claude Code CLI 一行接入</h2>
              <Button variant="default" size="xs" onClick={() => copy('cli', claudeCmd, 'CLI 命令')}>
                {copied === 'cli' ? '已复制' : '复制'}
              </Button>
            </div>
            <pre className="num mt-3 overflow-x-auto rounded-[10px] border border-[var(--border)] bg-[var(--background)] p-3 text-[12px] text-[var(--ink)]">
              {claudeCmd}
            </pre>
          </div>

          <div className="sb-surface p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-[var(--ink)]">Cursor / 通用 MCP JSON 配置</h2>
              <Button variant="default" size="xs" onClick={() => copy('json', jsonConfig, 'JSON 配置')}>
                {copied === 'json' ? '已复制' : '复制'}
              </Button>
            </div>
            <pre className="num mt-3 overflow-x-auto rounded-[10px] border border-[var(--border)] bg-[var(--background)] p-3 text-[12px] text-[var(--ink)]">
              {jsonConfig}
            </pre>
          </div>
        </section>

        <section className="sb-surface overflow-hidden">
          <div className="border-b border-[var(--border)] bg-[var(--background)]/45 px-4 py-3 sm:px-5">
            <h2 className="text-[14px] font-semibold text-[var(--ink)]">提供的 {MCP_TOOLS.length} 个只读工具</h2>
          </div>
          <div className="divide-y divide-[var(--border)]/80">
            {MCP_TOOLS.map((t) => (
              <div key={t.name} className="px-4 py-3.5 sm:px-5">
                <div className="flex flex-wrap items-center gap-2">
                  <code className="num rounded-[6px] border border-[var(--gold-border)] bg-[var(--gold-soft)] px-2 py-0.5 text-[12px] font-semibold text-[var(--gold)]">
                    {t.name}
                  </code>
                  <span className="text-[13.5px] font-medium text-[var(--ink)]">{t.title}</span>
                </div>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--ink-2)]">{t.desc}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="sb-surface p-4 sm:p-5">
          <h2 className="text-[14px] font-semibold text-[var(--ink)]">可以这样问 AI</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-[13px] leading-relaxed text-[var(--ink-2)]">
            <li>「帮我查一下 <code className="num text-[var(--ink)]">bakubaku</code> 和 <code className="num text-[var(--ink)]">花花公子</code> 目前在各道算子题上的差距，哪道题最适合追分？」</li>
            <li>「列出当前全部算子的榜首归属与赛程放点进度，哪道权重 ×3 的题冠亚军分差最小？」</li>
            <li>「看看 <code className="num text-[var(--ink)]">ConcatD</code> 前 5 名在公开用例上的实测耗时与 tbest 倍率。」</li>
            <li>「总榜前 50 名的分数线是多少？目前有多少支队伍已经全通？」</li>
            <li>「过去 6 小时有哪些队伍在藏分回撤（sandbag）或做 Probe 探测？」</li>
          </ul>
        </section>
      </main>

      <Footer />
    </div>
  );
}
