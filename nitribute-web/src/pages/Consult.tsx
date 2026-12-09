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
import { findToxicMaterials } from '../engine/guardrails';
import { getSlots } from '../engine/contracts';
import { buildCitationUrl } from '../engine/citation';
import { getLLMConfig, streamChatCompletion, hasLLMCredentials } from '../services/llm';
import type { ConsultState, EntityCache, OralHints, SearchHit, VerifyOutput } from '../engine/types';
import type { LLMMessage } from '../services/llm';
import {
  CORE_SYMPTOM_CHIPS, EXTRA_SYMPTOM_CHIPS,
  cleanMarkdownText, stripDisclaimer,
} from '../engine/format';
import { ConsultReport, type QaTurn } from '../components/ConsultReport';
import {
  saveConsult, loadSavedConsults, deleteSavedConsult,
  snapshotHits, buildConsultMarkdown, savedToMarkdownInput,
  exportMarkdownFile, markdownExportName, copyText, formatSavedAt,
  type SavedConsult,
} from '../services/savedConsults';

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
  const { warning, success } = useToaster();
  const [mode, setMode] = useState<'off' | 'ai' | 'saved'>('off');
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
  const [aiData, setAiData] = useState<VerifyOutput | null>(null);
  const [loading, setLoading] = useState(false);

  const [moreChipsOpen, setMoreChipsOpen] = useState(false);
  // 已保存问诊：列表 + 明细视图 + 当前结论保存状态（三者互不清空进行中对话）
  const [savedList, setSavedList] = useState<SavedConsult[]>(() => loadSavedConsults());
  const [activeRecord, setActiveRecord] = useState<SavedConsult | null>(null);
  const [savedCurrentId, setSavedCurrentId] = useState<string | null>(null);
  const [qaLog, setQaLog] = useState<QaTurn[]>([]);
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

  /** AI 最终辨证：检索词 → 本地多路取证 → AI 基于真实原文自证（max_tokens 4096）。 */
  const runAiDiagnose = async (queryText: string, retrievalTerms: string[]) => {
    setLoading(true);
    setSavedCurrentId(null); // 新一轮辨证：复位保存按钮为可保存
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
        const validation = validateVerifyOutput(parsed, whitelist, clauseIds, { round: 1, maxRounds: 1, evidenceHits: hits });
        if (!validation.ok || !validation.data) {
          setAiData(null);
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
        setAiData(data);
        setAiReply({ content: formatVerifiedReply(data, data.citations) });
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
    setSavedCurrentId(null); // 追加新追问：复位保存按钮为可保存
    setQaLog((previous) => [...previous, { role: 'question', text: userText.trim().slice(0, 120) }]);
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
    setQaLog((previous) => [...previous, { role: 'answer', text: (composed || '补充信息已足够，请直接辨证').slice(0, 120) }]);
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
    setAiData(null);
    setAiEvidence(null);
    setOffline(null);
    setSelectedChips([]);
    setOfflineInput('');
    setMoreChipsOpen(false);
    setSavedCurrentId(null);
    setActiveRecord(null);
    setQaLog([]);
  };

  const switchMode = (next: 'off' | 'ai' | 'saved') => {
    if (next === mode) return;
    // 「已保存」仅切换视图，不扰动进行中的离线检索 / AI 对话（状态隔离不丢失）；
    // 从「已保存」切回时也保留原工作台状态。
    if (next === 'saved' || mode === 'saved') {
      setMode(next);
      if (next === 'saved') setActiveRecord(null);
      return;
    }
    setMode(next);
    handleRestart();
  };

  const currentSymptoms = Object.values(state.slots)
    .filter((slot) => slot.value_id !== 'chief')
    .map((slot) => slot.label);
  const currentHits = snapshotHits(aiEvidence?.hits ?? []);

  /** 保存当前 AI 辨证结论到 localStorage（nitribute_saved_consults）。 */
  const handleSave = () => {
    if (!aiData && !aiReply?.content) return;
    const record = saveConsult({
      chief: state.chief || aiEvidence?.query || '（未填写主诉）',
      symptoms: currentSymptoms,
      qaHistory: qaLog,
      verifyOutput: aiData,
      rawMarkdown: aiData ? null : stripDisclaimer(aiReply?.content ?? ''),
      hits: currentHits,
    });
    if (record) {
      setSavedCurrentId(record.id);
      setSavedList(loadSavedConsults());
      success('问诊记录已保存');
    } else {
      warning('保存失败：本地存储不可用或已满');
    }
  };

  /** 导出 Markdown / 复制文本（AI 实时结论与已保存明细共用同一模板）。 */
  const exportLiveMarkdown = () => {
    exportMarkdownFile(
      markdownExportName(new Date()),
      buildConsultMarkdown({
        chief: state.chief || aiEvidence?.query || '（未填写主诉）',
        symptoms: currentSymptoms,
        qaHistory: qaLog,
        data: aiData,
        rawMarkdown: aiData ? null : stripDisclaimer(aiReply?.content ?? ''),
        hits: currentHits,
        generatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
      }),
    );
  };

  const handleCopy = async (text: string) => {
    if (await copyText(text)) success('已复制到剪贴板');
    else warning('复制失败，请手动选择文本复制');
  };

  const handleDeleteSaved = (id: string) => {
    if (!window.confirm('确定删除这条问诊记录？此操作不可恢复。')) return;
    const remaining = deleteSavedConsult(id);
    setSavedList(remaining);
    if (activeRecord?.id === id) setActiveRecord(null);
    success('已删除该问诊记录');
  };

  const llmConfig = getLLMConfig();
  const onlineReady = hasLLMCredentials(llmConfig);
  const directions = offline ? extractFormulaDirections(offline.hits) : [];
  const userAskedToxic = findToxicMaterials([offline?.query ?? '', state.chief, aiEvidence?.query ?? ''].join(' ')).length > 0;

  return (
    <div className="space-y-4">
      {/* 模式切换胶囊（no-print：导出 PDF 时隐藏交互层） */}
      <div className="no-print flex flex-wrap items-center gap-3 p-3 rounded-2xl border border-[#e6e3da] bg-white">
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
          <button
            onClick={() => switchMode('saved')}
            className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${mode === 'saved' ? 'bg-white text-primary-700 shadow-sm' : 'text-gray-600'}`}
          >
            已保存 ({savedList.length})
          </button>
        </div>
        <span className="text-xs text-gray-500">
          {mode === 'off' ? '现代症状速查工作台' : mode === 'ai' ? 'AI 主动引导 · 本地真实原文取证 · 同症异方鉴别' : '本地存档的辨证记录'}
        </span>
        <div className="flex-1" />
        {!onlineReady && mode === 'ai' && <span className="badge-warning">未配置 LLM，将降级为离线检索</span>}
        {(offline || aiStage !== 'initial') && <button onClick={handleRestart} className="btn-secondary">开始新问诊</button>}
      </div>

      {/* ============ 已保存问诊：列表与明细（查看不清空进行中对话） ============ */}
      {mode === 'saved' && (
        <div className="space-y-4">
          {activeRecord ? (
            <div className="space-y-4">
              {/* 明细操作栏：返回 / 导出 PDF / 导出 MD / 复制文本（打印时隐藏） */}
              <div className="no-print flex flex-wrap items-center gap-2">
                <button onClick={() => setActiveRecord(null)} className="btn-secondary text-sm">← 返回已保存列表</button>
                <span className="text-xs text-gray-500">保存于 {formatSavedAt(activeRecord.savedAt)}</span>
                <div className="flex-1" />
                <button onClick={() => window.print()} className="btn-secondary text-sm">导出 PDF</button>
                <button
                  onClick={() => exportMarkdownFile(markdownExportName(activeRecord.savedAt), buildConsultMarkdown(savedToMarkdownInput(activeRecord)))}
                  className="btn-secondary text-sm"
                >
                  导出 MD
                </button>
                <button
                  onClick={() => void handleCopy(buildConsultMarkdown(savedToMarkdownInput(activeRecord)))}
                  className="btn-ghost text-sm"
                >
                  复制文本
                </button>
              </div>
              <ConsultReport
                chief={activeRecord.chief}
                symptoms={activeRecord.symptoms}
                qaHistory={activeRecord.qaHistory}
                data={activeRecord.verifyOutput}
                rawMarkdown={activeRecord.rawMarkdown}
                hits={activeRecord.hits}
                generatedAt={formatSavedAt(activeRecord.savedAt)}
              />
            </div>
          ) : savedList.length === 0 ? (
            <p className="rounded-2xl border border-[#e6e3da] bg-white py-12 text-center text-sm text-gray-500">
              还没有已保存的问诊记录。在 AI 辨证得出结论后点击「保存此问诊」即可存档。
            </p>
          ) : (
            <div className="space-y-3">
              {savedList.map((record) => (
                <section key={record.id} className="rounded-2xl border border-[#e6e3da] bg-white p-4 shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-gray-500">{formatSavedAt(record.savedAt)}</div>
                    <span className="badge-primary">{record.verifyOutput?.six_jing || '未定'}</span>
                  </div>
                  <div className="mt-1 text-sm font-semibold text-gray-900">{record.chief}</div>
                  {record.verifyOutput?.candidate_formulas.length ? (
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {record.verifyOutput.candidate_formulas.map((name) => (
                        <Link key={name} to={`/entity/formula/${encodeURIComponent(name)}`} className="rounded-full bg-white px-2 py-0.5 text-xs text-primary-700 border border-primary-200 hover:bg-primary-100">
                          {name}
                        </Link>
                      ))}
                    </div>
                  ) : null}
                  <div className="mt-3 flex flex-wrap gap-2 no-print">
                    <button onClick={() => setActiveRecord(record)} className="btn-primary text-sm">查看详情</button>
                    <button
                      onClick={() => exportMarkdownFile(markdownExportName(record.savedAt), buildConsultMarkdown(savedToMarkdownInput(record)))}
                      className="btn-secondary text-sm"
                    >
                      导出
                    </button>
                    <button onClick={() => handleDeleteSaved(record.id)} className="btn-ghost text-sm text-red-600">
                      删除
                    </button>
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      )}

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
              {/* 默认仅一行核心高频症状胶囊，把 60% 首屏空间让给检索结果；更多症状折叠在开关后 */}
              <div className="flex flex-wrap items-center gap-1.5">
                {CORE_SYMPTOM_CHIPS.map((chip) => {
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
                <button
                  onClick={() => setMoreChipsOpen((open) => !open)}
                  className="rounded-full px-3 py-1 text-sm text-primary-700 transition-colors hover:bg-primary-100"
                  aria-expanded={moreChipsOpen}
                >
                  更多症状 {moreChipsOpen ? '▴' : '▾'}
                </button>
              </div>
              {moreChipsOpen && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-xs text-gray-400 w-14 shrink-0">更多</span>
                  {EXTRA_SYMPTOM_CHIPS.map((chip) => {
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
              )}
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
                      <div className="border-l-4 border-primary-300 bg-[#f8f7f2] rounded-r-xl p-3 font-serif text-sm leading-relaxed mb-2">
                        {cleanMarkdownText(String(hit.text || ''), 300)}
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

              {/* 报告操作栏：保存 / 导出 PDF / 导出 MD / 复制文本（no-print：导出时隐藏） */}
              <div className="no-print flex flex-wrap items-center gap-2">
                {!savedCurrentId ? (
                  <button
                    onClick={() => handleSave()}
                    className="btn-primary text-sm"
                    disabled={!aiData && !aiReply.content}
                  >
                    保存此问诊
                  </button>
                ) : (
                  <button disabled className="btn-secondary text-sm">已保存 ✓</button>
                )}
                <button onClick={() => window.print()} className="btn-secondary text-sm">导出 PDF</button>
                <button onClick={exportLiveMarkdown} className="btn-secondary text-sm">导出 MD</button>
                <button
                  onClick={() => void handleCopy(buildConsultMarkdown({
                    chief: state.chief || aiEvidence?.query || '（未填写主诉）',
                    symptoms: currentSymptoms,
                    qaHistory: qaLog,
                    data: aiData,
                    rawMarkdown: aiData ? null : stripDisclaimer(aiReply.content),
                    hits: currentHits,
                    generatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
                  }))}
                  className="btn-ghost text-sm"
                >
                  复制文本
                </button>
              </div>

              {/* 统一报告结构（与「已保存」明细完全一致）：打印抬头 + 主诉四诊摘要 + 核心定位
                  + 同症异方对比鉴别 + 自我审视 + 可点击原文证据 */}
              <ConsultReport
                chief={state.chief || aiEvidence?.query || ''}
                symptoms={currentSymptoms}
                qaHistory={qaLog}
                data={aiData}
                rawMarkdown={aiData ? null : stripDisclaimer(aiReply.content)}
                hits={currentHits}
                generatedAt={new Date().toLocaleString('zh-CN', { hour12: false })}
              />

              {/* 继续补充折叠输入（仅屏幕交互，导出 PDF 时隐藏） */}
              <details className="no-print rounded-2xl border border-[#e6e3da] bg-white p-4">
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
