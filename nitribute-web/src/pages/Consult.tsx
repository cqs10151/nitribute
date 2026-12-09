import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useToaster } from '../components/Toaster';
import { Markdown } from '../components/Markdown';
import {
  createConsultState, applyUserTurn, buildRetrieveQuery,
  formatOfflineReply, formatVerifiedReply, buildAiGuideUserPrompt, buildAiFinalUserPrompt,
  parseAiGuideStep, buildSystemPrompt,
  type GuideQuestion,
} from '../engine/consult';
import { unifiedSearch, getEntityCache } from '../engine/router';
import { loadOralHints } from '../engine/oral_match';
import { collectDbClauseIds, validateVerifyOutput, extractJsonFromText } from '../engine/verify';
import { findToxicMaterials, getToxicNotice, getToxicMaterials as getToxicList } from '../engine/guardrails';
import { getSlots } from '../engine/contracts';
import { verifyCitations, buildCitationUrl, type VerifiedCitation } from '../engine/citation';
import { getLLMConfig, streamChatCompletion, hasLLMCredentials } from '../services/llm';
import { execQuery } from '../services/db';
import type { ConsultState, EntityCache, OralHints, SearchHit } from '../engine/types';
import type { LLMMessage } from '../services/llm';

/** 离线模式：症状胶囊按寒热/汗出/口渴/疼痛/二便精神简明分组。 */
const CHIP_GROUPS: Array<{ label: string; chips: string[] }> = [
  { label: '寒热', chips: ['恶寒', '发热', '寒热往来'] },
  { label: '汗出', chips: ['无汗', '自汗'] },
  { label: '口渴', chips: ['口渴'] },
  { label: '疼痛', chips: ['头痛', '身痛'] },
  { label: '二便精神', chips: ['大便异常', '手脚冰凉'] },
];

const AI_EXAMPLES = ['感冒怕冷无汗', '发烧不怕冷口渴', '寒热往来胸胁苦满', '手脚冰凉想睡觉'];
const MAX_GUIDE_ROUNDS = 2;

interface EvidencePack {
  hits: SearchHit[];
  query: string;
}

/** 从命中条文提取高频方证方向（XX汤/散/丸 频次统计）。 */
function extractFormulaDirections(hits: SearchHit[]): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const hit of hits) {
    const probe = `${hit.heading}\n${hit.text}`;
    for (const m of probe.matchAll(/([一-龥]{2,6}(?:汤|散|丸))主之|宜([一-龥]{2,6}(?:汤|散|丸))/g)) {
      const name = (m[1] || m[2] || '').replace(/[「」『』"']/g, '');
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    for (const m of probe.matchAll(/「([^「」]{2,8}(?:汤|散|丸))」/g)) {
      const name = m[1].replace(/[「」『』"']/g, '');
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 6);
}

export function Consult() {
  const { warning } = useToaster();
  const [mode, setMode] = useState<'off' | 'ai'>('off');
  // 离线工作台：置顶输入 + 勾选胶囊实时检索
  const [offlineInput, setOfflineInput] = useState('');
  const [selectedChips, setSelectedChips] = useState<string[]>([]);
  const [offline, setOffline] = useState<EvidencePack | null>(null);
  const [offlineLoading, setOfflineLoading] = useState(false);
  // AI 工作台：initial / guide / conclusion 三阶段
  const [aiStage, setAiStage] = useState<'initial' | 'guide' | 'conclusion'>('initial');
  const [aiInput, setAiInput] = useState('');
  const [state, setState] = useState<ConsultState>(createConsultState('off'));
  const [guideQuestions, setGuideQuestions] = useState<GuideQuestion[] | null>(null);
  const [guideNote, setGuideNote] = useState('');
  const [guideSelections, setGuideSelections] = useState<Record<string, string[]>>({});
  const [guideRound, setGuideRound] = useState(0);
  const [aiEvidence, setAiEvidence] = useState<EvidencePack | null>(null);
  const [aiReply, setAiReply] = useState<{ content: string; degraded?: boolean; error?: string } | null>(null);
  const [citations, setCitations] = useState<VerifiedCitation[]>([]);
  const [loading, setLoading] = useState(false);
  const [toxicWarning, setToxicWarning] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const entityCacheRef = useRef<EntityCache | null>(null);
  const oralHintsRef = useRef<OralHints | null>(null);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [cache, hints] = await Promise.all([getEntityCache(), loadOralHints()]);
        if (!mounted) return;
        entityCacheRef.current = cache;
        oralHintsRef.current = hints;
      } catch (err) {
        if (mounted) warning('问诊资源初始化失败: ' + (err instanceof Error ? err.message : String(err)));
      }
    })();
    return () => {
      mounted = false;
    };
  }, [warning]);

  /** 已采集槽位计数：只统计 match=true 的槽位，分子永远 ≤ 分母。 */
  const collectedCount = getSlots().filter((slot) => slot.match && state.slots[slot.key]).length;
  const totalMatchSlots = getSlots().filter((slot) => slot.match).length;

  /** 离线检索：勾选胶囊/输入实时触发。 */
  const runOfflineSearch = async (chips: string[], extra: string) => {
    const query = [...chips, extra.trim()].filter(Boolean).join(' ') || '不适';
    setOfflineLoading(true);
    try {
      const cache = entityCacheRef.current ?? (await getEntityCache());
      const hints = oralHintsRef.current ?? (await loadOralHints());
      const hits = await unifiedSearch(query, 8, cache, { hints });
      setOffline({ hits, query });
    } catch (err) {
      warning('离线检索失败: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setOfflineLoading(false);
    }
  };

  const toggleChip = (chip: string) => {
    setSelectedChips((previous) => (previous.includes(chip) ? previous.filter((c) => c !== chip) : [...previous, chip]));
  };

  /** AI 判断候选主推方剂是否确实含峻烈药材（仅此时温和提示）。 */
  const candidateFormulasToxic = async (formulaNames: string[]): Promise<string[]> => {
    const toxic = getToxicList();
    const found: string[] = [];
    for (const name of formulaNames.slice(0, 8)) {
      const row = await execQuery<{ components?: string }>('SELECT components FROM formula WHERE name = ? LIMIT 1', [name]);
      const components = row[0]?.components ?? '';
      const hit = toxic.find((material) => components.includes(material));
      if (hit && !found.includes(hit)) found.push(hit);
    }
    return found;
  };

  /** AI 最终辨证：检索词 → 本地多路取证 → AI 基于真实原文自证（max_tokens 4096）。 */
  const runAiDiagnose = async (queryText: string, retrievalTerms: string[]) => {
    setLoading(true);
    setToxicWarning('');
    const cache = entityCacheRef.current ?? (await getEntityCache());
    const hints = oralHintsRef.current ?? (await loadOralHints());
    const evidenceQuery = retrievalTerms.filter(Boolean).join(' ') || queryText;
    const hits = await unifiedSearch(evidenceQuery, 8, cache, { hints });
    const config = getLLMConfig();
    if (!hasLLMCredentials(config)) {
      // 未配置 LLM：展示本地检索结果（不再只打印一句空洞提示）
      const reply = formatOfflineReply({ ...state, chief: queryText }, hits, evidenceQuery);
      setAiReply({ content: `${reply}\n\n【提示】未配置可用 LLM，以上为本地检索结果；配置后即可启用 AI 辨证。` });
      setAiEvidence({ hits, query: evidenceQuery });
      setAiStage('conclusion');
      setLoading(false);
      return;
    }

    const llmMessages: LLMMessage[] = [
      { role: 'system', content: buildSystemPrompt() },
      { role: 'user', content: buildAiFinalUserPrompt(queryText, hits, retrievalTerms) },
    ];
    try {
      const fullText = await streamChatCompletion(config, llmMessages, {}, {
        max_tokens: 4096, // 最终报告较长，1500 易截断导致 JSON 残缺
      });
      const parsed = extractJsonFromText(fullText);
      if (parsed) {
        const whitelist = new Set(hits.flatMap((hit) => [hit.chunk_id, hit.loc].filter(Boolean)));
        const clauseIds = await collectDbClauseIds();
        const validation = validateVerifyOutput(parsed, whitelist, clauseIds, { round: 1, maxRounds: 1 });
        if (!validation.ok || !validation.data) {
          // Schema 非法但已宽容降级：若已有有效文本则展示原文分析
          if (fullText.trim().length > 30) {
            setAiReply({ content: fullText, degraded: true });
            setAiEvidence({ hits, query: evidenceQuery });
            setAiStage('conclusion');
            return;
          }
          setAiReply({ content: 'AI 自证输出校验未通过。', error: validation.reasons.join('；') });
          setAiEvidence({ hits, query: evidenceQuery });
          setAiStage('conclusion');
          return;
        }
        const data = validation.data;
        const verifiedCitations = verifyCitations(data.citations, hits, clauseIds);
        const toxicInCandidates = await candidateFormulasToxic(data.candidate_formulas);
        const toxicFromUser = findToxicMaterials(queryText);
        if (toxicInCandidates.length > 0 || toxicFromUser.length > 0) {
          setToxicWarning(getToxicNotice());
        }
        setCitations(verifiedCitations);
        setAiReply({ content: formatVerifiedReply(data, verifiedCitations.filter((citation) => citation.verified)) });
      } else if (fullText.trim().length > 30) {
        // 关键兜底：AI 已生成有效文本但 JSON 不可解析 → 完整渲染原文分析 + 证据卡，不丢弃。
        setAiReply({
          content: fullText,
          degraded: true,
        });
      } else {
        setAiReply({ content: 'AI 未返回可解析内容。', error: 'AI 返回内容为空或过短。' });
      }
      setAiEvidence({ hits, query: evidenceQuery });
      setAiStage('conclusion');
    } catch (err) {
      // 网络/鉴权失败：仅一处清晰报错，本地检索结果完整展示在下方。
      const reason = err instanceof Error ? err.message : String(err);
      const reply = formatOfflineReply({ ...state, chief: queryText }, hits, evidenceQuery);
      setAiReply({ content: reply, error: reason });
      setAiEvidence({ hits, query: evidenceQuery });
      setAiStage('conclusion');
      warning('AI 辨证失败：' + reason);
    } finally {
      setLoading(false);
    }
  };

  /** AI 引导追问（限 MAX_GUIDE_ROUNDS 轮，max_tokens 1200）。 */
  const runAiGuide = async (userText: string) => {
    setLoading(true);
    setToxicWarning('');
    const config = getLLMConfig();
    if (!hasLLMCredentials(config)) {
      await runOfflineSearch([userText], '');
      return;
    }
    const afterUser = applyUserTurn(state, userText);
    setState(afterUser);
    const llmMessages: LLMMessage[] = [
      { role: 'system', content: buildSystemPrompt() },
      { role: 'user', content: buildAiGuideUserPrompt(userText, afterUser.slots) },
    ];
    try {
      const fullText = await streamChatCompletion(config, llmMessages, {}, { max_tokens: 1200 });
      const step = parseAiGuideStep(fullText);
      if (!step || step.action === 'diagnose' || !step.questions || step.questions.length === 0) {
        // 解析失败或已足够辨证：直接进入最终辨证（AI 检索词 + 本地 RAG）
        const terms = step?.retrieval_terms ?? [buildRetrieveQuery(afterUser)].filter((t) => t && t !== '不适');
        await runAiDiagnose(afterUser.chief || userText, terms);
        return;
      }
      const questions = (step.questions as GuideQuestion[]).filter((q) => typeof q !== 'string');
      if (questions.length === 0) {
        const terms = [buildRetrieveQuery(afterUser)].filter((t) => t && t !== '不适');
        await runAiDiagnose(afterUser.chief || userText, terms);
        return;
      }
      setGuideQuestions(questions.length > 0 ? questions : null);
      setGuideSelections({});
      setGuideNote('');
      setGuideRound((round) => Math.min(round + 1, MAX_GUIDE_ROUNDS));
      setAiStage('guide');
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      setGuideQuestions(null);
      setAiStage('initial');
      warning('AI 引导失败：' + reason);
    } finally {
      setLoading(false);
    }
  };

  /** 确认选框追问：拼合回答（内嵌补充说明）回传 AI。 */
  const confirmGuide = async () => {
    if (!guideQuestions || loading) return;
    const composed = guideQuestions
      .map((q) => {
        const picked = guideSelections[q.id ?? ''] ?? [];
        const note = q.id === 'note' ? guideNote.trim() : '';
        return picked.length > 0 ? `${q.label}：${picked.join('、')}` : note ? `${q.label}：${note}` : '';
      })
      .filter(Boolean)
      .join('；');
    const nextState = applyUserTurn(state, composed || '补充信息已足够，请直接辨证');
    setState(nextState);
    setGuideQuestions(null);
    setGuideNote('');
    setGuideSelections({});
    if (guideRound + 1 >= MAX_GUIDE_ROUNDS) {
      await runAiDiagnose(nextState.chief, [buildRetrieveQuery(nextState)].filter((t) => t && t !== '不适'));
    } else {
      await runAiGuide(composed || nextState.chief);
    }
  };

  /** 跳过追问，立即辨证（全分支复位 loading）。 */
  const skipToDiagnose = async () => {
    if (loading) return;
    setGuideQuestions(null);
    await runAiDiagnose(state.chief, [buildRetrieveQuery(state)].filter((t) => t && t !== '不适'));
  };

  const startAiConsult = (text: string) => {
    if (!text.trim() || loading) return;
    setAiInput('');
    void runAiGuide(text);
  };

  const handleRestart = () => {
    setState(createConsultState('off'));
    setAiStage('initial');
    setGuideQuestions(null);
    setGuideSelections({});
    setGuideNote('');
    setGuideRound(0);
    setAiReply(null);
    setAiEvidence(null);
    setCitations([]);
    setOffline(null);
    setSelectedChips([]);
    setOfflineInput('');
    setToxicWarning('');
  };

  const switchMode = (next: 'off' | 'ai') => {
    setMode(next);
    handleRestart();
  };

  const llmConfig = getLLMConfig();
  const onlineReady = hasLLMCredentials(llmConfig);
  const directions = offline ? extractFormulaDirections(offline.hits) : [];
  const userAskedToxic = findToxicMaterials([offline?.query ?? '', state.chief, aiEvidence?.query ?? ''].join(' ')).length > 0;

  return (
    <div className="space-y-4">
      {/* 模式切换胶囊 */}
      <div className="flex flex-wrap items-center gap-3 p-3 rounded-2xl border border-[#e6e3da] bg-white">
        <div className="inline-flex rounded-full border border-[#e5e3da] bg-[#f0efe9] p-1">
          <button
            onClick={() => switchMode('off')}
            className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${mode === 'off' ? 'bg-white text-primary-700 shadow-sm' : 'text-gray-600'}`}
          >
            离线检索
          </button>
          <button
            onClick={() => switchMode('ai')}
            className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${mode === 'ai' ? 'bg-white text-primary-700 shadow-sm' : 'text-gray-600'}`}
          >
            AI 辨证
          </button>
        </div>
        <span className="text-xs text-gray-500">
          {mode === 'off' ? '现代症状速查工作台' : 'AI 主动引导 · 本地真实原文取证 · 同症异方鉴别'}
        </span>
        <div className="flex-1" />
        {!onlineReady && mode === 'ai' && <span className="badge-warning">未配置 LLM，将降级为离线检索</span>}
        {(offline || aiStage !== 'initial') && <button onClick={handleRestart} className="btn-secondary">开始新问诊</button>}
      </div>

      {/* ============ 离线检索工作台：输入置顶、永不锁死 ============ */}
      {mode === 'off' && (
        <div className="space-y-4">
          <section className="rounded-2xl border border-[#e6e3da] bg-white p-4 shadow-sm">
            <div className="flex gap-2">
              <input
                value={offlineInput}
                onChange={(e) => setOfflineInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void runOfflineSearch([...selectedChips, offlineInput], '');
                }}
                placeholder="输入症状（Enter 检索），或点选下方胶囊实时过滤..."
                className="input flex-1"
              />
              <button
                onClick={() => void runOfflineSearch([...selectedChips, offlineInput], '')}
                disabled={offlineLoading}
                className="btn-primary"
              >
                {offlineLoading ? '检索中...' : '检索'}
              </button>
            </div>
            <div className="mt-3 space-y-2">
              {CHIP_GROUPS.map((group) => (
                <div key={group.label} className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-gray-400 w-14 shrink-0">{group.label}</span>
                  {group.chips.map((chip) => {
                    const active = selectedChips.includes(chip);
                    return (
                      <button
                        key={chip}
                        onClick={() => toggleChip(chip)}
                        className={`rounded-full px-3 py-1 text-sm transition-colors ${active ? 'bg-primary-600 text-white' : 'bg-[#f0efe9] text-gray-700 hover:bg-primary-100'}`}
                      >
                        {chip}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </section>

          {offline && (
            <>
              {/* 离线检索方向总结卡：已选线索 + 高频方证方向（可点击跳方剂详情） */}
              <section className="rounded-2xl border border-primary-200 bg-primary-50 p-4">
                <div className="text-sm font-semibold text-primary-800 mb-2">离线检索方向总结</div>
                <div className="flex flex-wrap items-center gap-1.5 mb-2">
                  <span className="text-xs text-gray-500">已选线索：</span>
                  {(offline.query === '不适' ? [] : offline.query.split(' ')).map((term) => (
                    <span key={term} className="rounded-full bg-white px-2 py-0.5 text-xs text-primary-700 border border-primary-100">{term}</span>
                  ))}
                </div>
                {directions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-gray-500">高频命中方证：</span>
                    {directions.map((d) => (
                      <Link key={d.name} to={`/entity/formula/${encodeURIComponent(d.name)}`} className="rounded-full bg-white px-2.5 py-0.5 text-xs font-medium text-primary-700 border border-primary-200 hover:bg-primary-100">
                        {d.name}（{d.count}次）
                      </Link>
                    ))}
                  </div>
                )}
              </section>

              {/* 每条条文独立白卡片：绿色左边框原文块 + 富文本 + 查看前后文 */}
              <div className="space-y-3">
                {offline.hits.map((hit, index) => {
                  // 温和提示：仅用户主动搜附子/乌头 或 该条主推方确实含该药材才提示
                  const hitToxic = userAskedToxic || findToxicMaterials(`${hit.heading}\n${hit.text}`).length > 0;
                  return (
                    <article key={hit.chunk_id || index} className="rounded-2xl border border-[#e6e3da] bg-white p-4 shadow-sm">
                      <div className="flex items-center gap-2 mb-2">
                        <span className="badge-primary">{hit.source}</span>
                        <h3 className="font-semibold text-gray-900">{hit.heading}</h3>
                      </div>
                      <div className="border-l-4 border-primary-300 bg-[#f8f7f2] rounded-r-xl p-3 font-serif text-sm leading-relaxed whitespace-pre-wrap mb-2">
                        {String(hit.text || '').slice(0, 300)}
                      </div>
                      <Markdown text={String(hit.text || '').slice(300, 700)} />
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-gray-500">
                        <Link to={buildCitationUrl(hit)} className="text-primary-600 hover:underline">查看原文前后文 →</Link>
                        {hit.is_oral_hit && hit.treatment && (
                          <span className="px-2 py-0.5 bg-primary-50 text-primary-700 rounded">治法参考：{hit.treatment}</span>
                        )}
                      </div>
                      {hitToxic && (
                        <p className="mt-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2">
                          温馨提示：本条涉及附子（或乌头类）等温阳峻药，经方应用讲究炮制规范与先煎久煎法度；学习了解即可，临证用药须由执业中医师面诊处方。
                        </p>
                      )}
                    </article>
                  );
                })}
                {offline.hits.length === 0 && (
                  <p className="py-8 text-center text-sm text-gray-500">未命中条文——资料里没有，不编造。可调整胶囊或输入更具体的症状。</p>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* ============ AI 辨证工作台：三段式 ============ */}
      {mode === 'ai' && (
        <div className="space-y-4">
          {aiStage === 'initial' && (
            <section className="rounded-2xl border border-[#e6e3da] bg-white p-6 shadow-sm">
              <div className="mx-auto max-w-2xl text-center py-6">
                <p className="text-lg font-semibold text-gray-900">描述您的症状，AI 按十问歌温和引导并基于真实原文辨证</p>
                <p className="mt-1 text-sm text-gray-500">本地《伤寒》《金匮》条文与倪师讲稿多路取证 · 同症异方鉴别 · 可核验引用</p>
                <textarea
                  value={aiInput}
                  onChange={(e) => setAiInput(e.target.value)}
                  onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    startAiConsult(aiInput);
                  }
                }}
                  placeholder="例如：感冒怕冷，没有汗，头痛身疼..."
                  rows={3}
                  className="input mt-4 resize-none text-center"
                  disabled={loading}
                />
                <button
                  onClick={() => startAiConsult(aiInput)}
                  disabled={!aiInput.trim() || loading}
                  className="btn-primary mt-3"
                >
                  {loading ? '处理中...' : '开始 AI 辨证'}
                </button>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  {AI_EXAMPLES.map((q) => (
                    <button key={q} onClick={() => startAiConsult(q)} className="rounded-full bg-primary-100 px-4 py-2 text-sm text-primary-700 transition-colors hover:bg-primary-200">
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            </section>
          )}

          {aiStage === 'guide' && guideQuestions && (
            <section className="space-y-4">
              {/* 精简胶囊汇总主诉与已答线索 */}
              <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-[#e6e3da] bg-white p-3">
                <span className="text-xs text-gray-500">已答线索：</span>
                {Object.entries(state.slots).map(([key, value]) => (
                  <span key={key} className="rounded-full bg-[#eef2e6] px-2.5 py-1 text-xs font-medium text-primary-700">{value.label}</span>
                ))}
              </div>

              {/* AI 四诊补充卡片：结构化问题 + 选项胶囊 + 内嵌补充输入 + 按钮 */}
              <div className="rounded-2xl border border-primary-200 bg-white p-4 shadow-sm">
                <div className="text-sm font-semibold text-gray-900 mb-3">AI 四诊补充（{guideRound}/{MAX_GUIDE_ROUNDS} 轮）</div>
                <div className="space-y-3">
                  {guideQuestions.map((q, index) => (
                    <div key={q.id ?? index} className="space-y-2">
                      <div className="text-sm font-medium text-gray-800">{q.label}</div>
                      <div className="flex flex-wrap gap-2">
                        {(q.options ?? []).map((option) => {
                          const picked = guideSelections[q.id ?? ''] ?? [];
                          const active = picked.includes(option);
                          return (
                            <button
                              key={option}
                              onClick={() => setGuideSelections((previous) => ({
                                ...previous,
                                [q.id ?? index]: q.multi === true
                                  ? (active ? picked.filter((p) => p !== option) : [...picked, option])
                                  : [option],
                              }))}
                              className={`rounded-full px-3 py-1.5 text-sm transition-colors ${active ? 'bg-primary-600 text-white' : 'bg-[#f0efe9] text-gray-700 hover:bg-primary-100'}`}
                            >
                              {option}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
                {/* 补充说明（可选）直接内嵌在卡片底部 */}
                <textarea
                  value={guideNote}
                  onChange={(e) => setGuideNote(e.target.value)}
                  placeholder="补充说明（可选），如“小便黄”“手脚凉”..."
                  rows={2}
                  className="input mt-3 resize-none text-sm"
                />
                <div className="mt-3 flex flex-wrap gap-2">
                  <button onClick={() => void confirmGuide()} className="btn-primary" disabled={loading}>
                    {loading ? '处理中...' : '确认并继续'}
                  </button>
                  <button
                    onClick={() => void skipToDiagnose()}
                    className="rounded-full border border-primary-300 bg-primary-50 px-4 py-2 text-sm font-medium text-primary-700 transition-colors hover:bg-primary-100"
                  >
                    跳过追问，立即辨证
                  </button>
                </div>
              </div>
            </section>
          )}

          {aiStage === 'conclusion' && aiReply && (
            <div className="space-y-4">
              {/* 仅一处报错（红框 + Toast 重复已去除） */}
              {aiReply.error && (
                <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                  AI 辨证失败：{aiReply.error}（以下为本地检索结果）
                </div>
              )}
              {aiReply.degraded && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                  已展示 AI 原文分析，结构化卡片已做兼容降级。
                </div>
              )}

              {/* 全宽现代分栏报告：桌面 lg:grid-cols-12，左 8 核心 / 右 4 证据 */}
              <div className="grid gap-4 lg:grid-cols-12">
                <div className="space-y-4 lg:col-span-8">
                  {/* 1. 核心定位卡 */}
                  <section className="rounded-2xl border border-primary-200 bg-primary-50 p-4">
                    <div className="text-sm font-semibold text-primary-800 mb-2">核心定位</div>
                    <div className="text-sm text-gray-800">
                      六经：<strong>{aiReply.content.includes('六经') ? aiReply.content.match(/【六经定位】(\S+)/)?.[1] : '详见原文'}</strong>
                    </div>
                    <div className="mt-1 text-sm text-gray-700">
                      病机：{aiReply.content.match(/【病机】([^\n]+)/)?.[1] ?? '详见原文分析'}
                    </div>
                    {(aiReply.content.match(/【候选方证】([^\n]+)/)?.[1] ?? '').split('、').filter(Boolean).map((name) => (
                      <Link key={name} to={`/entity/formula/${encodeURIComponent(name)}`} className="inline-block mt-1 rounded-full bg-white px-2.5 py-0.5 text-xs font-medium text-primary-700 border border-primary-200 hover:bg-primary-100">
                        {name}
                      </Link>
                    ))}
                  </section>

                  {/* 2. 同症异方鉴别卡 */}
                  {(() => {
                    const differential = aiReply.content.match(/【同症异方鉴别】([\s\S]*?)(?=【自我审视|$)/)?.[1];
                    return differential ? (
                      <section className="rounded-2xl border border-[#e6e3da] bg-white p-4">
                        <div className="text-sm font-semibold text-gray-900 mb-1">同症异方对比鉴别</div>
                        <Markdown text={differential} />
                      </section>
                    ) : null;
                  })()}

                  {/* 3. 自我审视与禁忌边界卡（仅核心方药确含附子/乌头时温和提示） */}
                  {(() => {
                    const selfCheck = aiReply.content.match(/【自我审视与禁忌边界】([\s\S]*?)(?=【置信度|$)/)?.[1];
                    return selfCheck ? (
                      <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
                        <div className="text-sm font-semibold text-amber-800 mb-1">自我审视与禁忌边界</div>
                        <Markdown text={selfCheck} />
                      </section>
                    ) : null;
                  })()}

                  {/* AI 原文分析（Markdown 完整渲染，degraded 时为主体） */}
                  <section className="rounded-2xl border border-[#e6e3da] bg-white p-4">
                    <div className="text-sm font-semibold text-gray-900 mb-2">AI 辨证分析</div>
                    <Markdown text={aiReply.content} />
                  </section>

                  {/* 5. 底部：继续补充折叠输入 */}
                  <details className="rounded-2xl border border-[#e6e3da] bg-white p-4">
                    <summary className="cursor-pointer text-sm font-semibold text-gray-900">继续补充症状追问</summary>
                    <div className="mt-3 flex gap-2">
                      <input
                        id="ai-continue-input"
                        placeholder="补充症状后继续追问..."
                        className="input flex-1 text-sm"
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            const value = (e.target as HTMLInputElement).value;
                            setState((previous) => applyUserTurn(previous, value));
                            void runAiGuide(value || '请继续补充症状');
                          }
                        }}
                      />
                      <button
                        onClick={() => {
                          const input = document.querySelector<HTMLInputElement>('#ai-continue-input');
                          const value = input?.value ?? '';
                          setState((previous) => applyUserTurn(previous, value));
                          void runAiGuide(value || '请继续补充症状');
                        }}
                        className="btn-secondary text-sm"
                      >
                        继续
                      </button>
                    </div>
                  </details>
                </div>

                {/* 4. 右侧：可核验原文证据栏（每条单独成卡，点击直达前后文） */}
                <div className="space-y-3 lg:col-span-4">
                  <div className="text-sm font-semibold text-gray-900">原文证据</div>
                  {(aiEvidence?.hits ?? []).slice(0, 6).map((hit, index) => (
                    <Link
                      key={hit.chunk_id || index}
                      to={buildCitationUrl(hit)}
                      className="block rounded-2xl border border-[#eef2e6] bg-[#f8f7f2] p-3 transition-colors hover:border-primary-200"
                    >
                      <div className="text-xs text-gray-500">{hit.source} · {hit.heading}</div>
                      <div className="mt-1 text-sm text-gray-700 line-clamp-2">{String(hit.text || '').slice(0, 100)}</div>
                    </Link>
                  ))}
                  {citations.filter((citation) => citation.verified).length > 0 && (
                    <details className="rounded-2xl border border-[#e6e3da] bg-white p-3">
                      <summary className="cursor-pointer text-xs text-gray-600">可核验引用 ({citations.filter((citation) => citation.verified).length})</summary>
                      <div className="mt-2 space-y-1 text-xs text-gray-600">
                        {citations.filter((citation) => citation.verified).map((citation, index) => (
                          <div key={index} className="rounded bg-white/50 p-2">
                            {citation.quote || citation.chunk_id}
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 常驻免责提醒（全站一处） */}
      <p className="text-center text-xs text-gray-500">
        内容仅供学习研究参考，不构成诊断、处方或治疗建议，不可替代执业医师面诊；身体不适请及时线下就医。
      </p>
      <p className="text-center text-xs text-gray-400">
        对话轮次：{state.turns} · 已采集槽位：{collectedCount} / {totalMatchSlots}
      </p>
      <div ref={messagesEndRef} />
    </div>
  );
}
