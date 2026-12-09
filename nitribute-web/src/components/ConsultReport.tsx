// 统一辨证报告视图：AI 实时结论与「已保存」明细共用完全相同的现代报告结构。
// 含 print-only 打印抬头（仅导出 PDF 时显示）与可点击原文证据卡。
import { Link } from 'react-router-dom';
import { buildCitationUrl } from '../engine/citation';
import { cleanMarkdownText } from '../engine/format';
import { getDisclaimer } from '../engine/contracts';
import type { VerifyOutput } from '../engine/types';
import type { QaTurn, ReportEvidence } from '../services/savedConsults';

export type { QaTurn, ReportEvidence };

export interface ConsultReportProps {
  chief: string;
  symptoms: string[];
  qaHistory: QaTurn[];
  data: VerifyOutput | null;
  /** 降级时的 Markdown 原文分析（结构化数据为 null 时展示）。 */
  rawMarkdown?: string | null;
  hits: ReportEvidence[];
  /** 打印抬头上的生成日期。 */
  generatedAt: string;
}

export function ConsultReport({
  chief, symptoms, qaHistory, data, rawMarkdown, hits, generatedAt,
}: ConsultReportProps) {
  const evidenceHits = hits.filter((hit) => hit.chunk_id || hit.loc);
  const citations = data?.citations ?? [];
  return (
    <div className="space-y-4">
      {/* 打印抬头：屏幕隐藏，导出 PDF 时统一显示（报告头 + 生成日期 + 主诉四诊摘要） */}
      <div className="print-only border-b border-gray-300 pb-3">
        <h1 className="text-lg font-bold text-gray-900">致敬倪师 · AI 辨证学习报告</h1>
        <p className="mt-1 text-xs text-gray-600">
          生成日期：{generatedAt} · 主诉：{chief || '—'}
        </p>
        <p className="text-xs text-gray-600">四诊摘要：{symptoms.join('、') || '—'}</p>
      </div>

      {/* 主诉与四诊问答摘要 */}
      <section className="rounded-2xl border border-[#e6e3da] bg-white p-4">
        <div className="text-sm font-semibold text-gray-900 mb-2">主诉与四诊问答摘要</div>
        <div className="text-sm text-gray-800">主诉：{chief || '—'}</div>
        {symptoms.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1.5">
            {symptoms.map((symptom) => (
              <span key={symptom} className="rounded-full bg-[#eef2e6] px-2 py-0.5 text-xs text-primary-700">{symptom}</span>
            ))}
          </div>
        )}
        {qaHistory.length > 0 && (
          <ol className="mt-2 space-y-1 text-xs text-gray-600">
            {qaHistory.map((turn, index) => (
              <li key={index}>
                {turn.role === 'question' ? '问' : '答'}：{turn.text}
              </li>
            ))}
          </ol>
        )}
      </section>

      {data ? (
        <>
          {/* 核心定位卡 */}
          <section className="rounded-2xl border border-primary-200 bg-primary-50 p-4">
            <div className="text-sm font-semibold text-primary-800 mb-2">核心定位</div>
            <div className="flex flex-wrap items-center gap-1.5 text-sm text-gray-800">
              <span>六经：<strong>{data.six_jing}</strong></span>
              <span className="rounded-full bg-white px-2 py-0.5 text-xs text-primary-700 border border-primary-100">
                表里={data.eight_gang.biao_li} · 寒热={data.eight_gang.han_re} · 虚实={data.eight_gang.xu_shi} · 阴阳={data.eight_gang.yin_yang}
              </span>
            </div>
            <div className="mt-1 text-sm text-gray-700">病机：{data.bingji || '未定'}</div>
            {data.candidate_formulas.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-1.5">
                {data.candidate_formulas.map((name) => (
                  <Link key={name} to={`/entity/formula/${encodeURIComponent(name)}`} className="rounded-full bg-white px-2.5 py-0.5 text-xs font-medium text-primary-700 border border-primary-200 hover:bg-primary-100">
                    {name}
                  </Link>
                ))}
              </div>
            )}
            {data.reasoning_chain && (
              <div className="mt-2 border-t border-primary-100 pt-1 text-xs text-gray-500">
                辨证思路：{data.reasoning_chain.length > 80 ? `${data.reasoning_chain.slice(0, 80)}…` : data.reasoning_chain}
              </div>
            )}
          </section>

          {/* 同症异方对比鉴别卡：紧凑对比列表 */}
          {(data.differential ?? []).length > 0 && (
            <section className="rounded-2xl border border-[#e6e3da] bg-white p-4">
              <div className="text-sm font-semibold text-gray-900 mb-2">同症异方对比鉴别</div>
              <div className="space-y-2">
                {(data.differential ?? []).map((entry, index) => (
                  <div key={index} className="flex gap-2 rounded-xl bg-[#f8f7f2] p-2.5">
                    <span className="shrink-0 rounded-lg bg-white px-2 py-0.5 text-xs font-semibold text-primary-800 border border-primary-100">
                      {entry.formula || `对比 ${index + 1}`}
                    </span>
                    <div className="text-sm leading-relaxed text-gray-700">
                      {entry.diff_point}
                      {entry.switch_condition ? <span className="mt-0.5 block text-xs text-gray-500">转方：{entry.switch_condition}</span> : null}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 自我审视与禁忌边界卡：3 条短要点 */}
          {(data.self_check ?? []).length > 0 && (
            <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
              <div className="text-sm font-semibold text-amber-800 mb-2">自我审视与禁忌边界</div>
              <ul className="space-y-1.5">
                {(data.self_check ?? []).map((item, index) => (
                  <li key={index} className="flex gap-2 text-sm leading-relaxed text-amber-900">
                    <span className="shrink-0">·</span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      ) : (
        /* 降级：结构化解析失败时才渲染 Markdown 全文 */
        <section className="rounded-2xl border border-[#e6e3da] bg-white p-4">
          <div className="text-sm font-semibold text-gray-900 mb-2">AI 辨证分析（降级原文）</div>
          <pre className="whitespace-pre-wrap font-serif text-sm leading-relaxed text-gray-700">{rawMarkdown || '（无内容）'}</pre>
        </section>
      )}

      {/* 原文证据：左结论 / 右证据双栏，证据卡可点击跳转前后文 */}
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-8">
          {data && citations.length > 0 && (
            <section className="rounded-2xl border border-[#e6e3da] bg-white p-4">
              <div className="text-sm font-semibold text-gray-900 mb-2">可核验引用</div>
              <div className="space-y-1 text-xs text-gray-600">
                {citations.slice(0, 5).map((citation, index) => (
                  <div key={index} className="rounded bg-[#f8f7f2] p-2">
                    {citation.quote || citation.chunk_id}
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
        <div className="space-y-3 lg:col-span-4">
          <div className="text-sm font-semibold text-gray-900">原文证据</div>
          {evidenceHits.length === 0 ? (
            <div className="rounded-2xl border border-[#e6e3da] bg-white p-3 text-xs leading-relaxed text-gray-500">
              本次辨证未检索到原文证据。
            </div>
          ) : (
            evidenceHits.map((hit, index) => (
              <Link
                key={hit.chunk_id || hit.loc || index}
                to={buildCitationUrl({ type: 'chunk', loc: hit.loc, chunk_id: hit.chunk_id, heading: hit.heading })}
                className="block rounded-2xl border border-[#eef2e6] bg-[#f8f7f2] p-3 transition-all hover:border-primary-300 hover:shadow-sm"
              >
                <div className="text-xs text-gray-500">{hit.source} · {hit.heading}</div>
                <div className="mt-1 text-sm text-gray-700 line-clamp-2">{cleanMarkdownText(hit.text, 100)}</div>
                <div className="mt-1.5 text-xs text-primary-600">查看原文前后文 →</div>
              </Link>
            ))
          )}
        </div>
      </div>

      {/* 免责声明：报告末尾仅一条 */}
      <p className="text-center text-xs leading-relaxed text-gray-500">
        {getDisclaimer().replace('【免责声明】', '')}
      </p>
    </div>
  );
}
