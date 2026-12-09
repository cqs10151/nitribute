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

interface Message {
  role: 'user' | 'assistant';
  content: string;
  hits?: SearchHit[];
  citations?: VerifiedCitation[];
  stateSnapshot?: ConsultState;
  streaming?: boolean;
  questions?: string[] | GuideQuestion[];
  canSkip?: boolean;
  errorText?: string;
  differential?: string;
  selfCheck?: string;
}

/** 离线模式快捷症状勾选胶囊板（可多选，与自由输入叠加）。 */
const SYMPTOM_CHIPS = ['恶寒', '发热', '寒热往来', '无汗', '自汗', '口渴', '胸胁苦满', '手足厥冷', '大便异常'];

const MAX_GUIDE_ROUNDS = 2;

/** 聊天气泡展示时剥离重复的长段免责声明（改为输入框上方一条常驻提醒）。 */
function stripDisclaimer(text: string): string {
  return text.replace(/\n{2,}【免责声明】[\s\S]*$/, '').trimEnd();
}

export function Consult() {
  const { warning } = useToaster();
  const [messages, setMessages] = useState<Message[]>([]);
  const [state, setState] = useState<ConsultState>(createConsultState('off'));
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<'off' | 'ai'>(('off' as const));
  const [guideRound, setGuideRound] = useState(0);
  const [selectedChips, setSelectedChips] = useState<string[]>([]);
  const [toxicWarning, setToxicWarning] = useState('');
  const [guideSelections, setGuideSelections] = useState<Record<string, string[]>>({});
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

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const appendMessage = (message: Message) => setMessages((previous) => [...previous, message]);
  const updateLastMessage = (patch: Partial<Message>) => {
    setMessages((previous) => previous.map((item, index) => (index === previous.length - 1 ? { ...item, ...patch } : item)));
  };

  /** 判断 AI 重点推荐的候选方剂是否确实包含峻烈药材（避免召回偶然命中就报警）。 */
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

  /** 离线检索模式：快速症状检索与条文对照，不强行机械追问。 */
  const runOffline = async (afterUser: ConsultState) => {
    const query = buildRetrieveQuery(afterUser);
    const cache = entityCacheRef.current ?? (await getEntityCache());
    const hints = oralHintsRef.current ?? (await loadOralHints());
    const hits = await unifiedSearch(query, 8, cache, { hints });
    const reply = formatOfflineReply(afterUser, hits, query);
    appendMessage({ role: 'assistant', content: reply, hits, stateSnapshot: { ...afterUser, done: true } });
    setState({ ...afterUser, done: true });
  };

  /** AI 辨证模式 Step2/3：检索词 → 本地多路取证 → AI 基于真实原文自证。 */
  const runAiDiagnose = async (afterUser: ConsultState, retrievalTerms: string[]) => {
    const evidenceQuery = retrievalTerms.filter(Boolean).join(' ') || afterUser.chief || buildRetrieveQuery(afterUser);
    const cache = entityCacheRef.current ?? (await getEntityCache());
    const hints = oralHintsRef.current ?? (await loadOralHints());
    const hits = await unifiedSearch(evidenceQuery, 8, cache, { hints });
    const config = getLLMConfig();
    if (!hasLLMCredentials(config)) {
      const reply = formatOfflineReply(afterUser, hits, evidenceQuery);
      appendMessage({
        role: 'assistant',
        content: `${reply}\n\n【AI 辨证降级】未配置可用 LLM；已退回本地检索模式。`,
        hits,
        stateSnapshot: { ...afterUser, done: true },
      });
      setState({ ...afterUser, done: true });
      return;
    }

    const llmMessages: LLMMessage[] = [
      { role: 'system', content: buildSystemPrompt() },
      { role: 'user', content: buildAiFinalUserPrompt(afterUser.chief || evidenceQuery, hits, retrievalTerms) },
    ];
    appendMessage({ role: 'assistant', content: 'AI 正在基于本地经典原文自证...', streaming: true });
    let streamed = '';
    try {
      const fullText = await streamChatCompletion(config, llmMessages, {
        onChunk: (delta) => {
          streamed += delta;
          updateLastMessage({ content: streamed });
        },
      });
      const parsed = extractJsonFromText(fullText);
      if (!parsed) throw new Error('AI 未返回可解析 JSON；已退回本地检索结果。');
      const whitelist = new Set(hits.flatMap((hit) => [hit.chunk_id, hit.loc].filter(Boolean)));
      const clauseIds = await collectDbClauseIds();
      const validation = validateVerifyOutput(parsed, whitelist, clauseIds, { round: 1, maxRounds: 1 });
      if (!validation.ok || !validation.data) {
        throw new Error(validation.reasons.join('；') || 'AI 自证输出非法；已退回本地检索结果。');
      }
      const data = validation.data;
      const verifiedCitations = verifyCitations(data.citations, hits, clauseIds);
      const toxicInCandidates = await candidateFormulasToxic(data.candidate_formulas);
      const toxicFromUser = findToxicMaterials(afterUser.chief);
      if (toxicInCandidates.length > 0 || toxicFromUser.length > 0) {
        setToxicWarning(getToxicNotice());
      }
      const finalState: ConsultState = { ...afterUser, done: true, ...data, toxic_materials: [...toxicInCandidates, ...toxicFromUser] };
      updateLastMessage({
        content: formatVerifiedReply(data, verifiedCitations.filter((citation) => citation.verified)),
        hits,
        citations: verifiedCitations,
        streaming: false,
        differential: data.differential,
        selfCheck: data.self_check,
        stateSnapshot: finalState,
      });
      setState(finalState);
    } catch (err) {
      // 网络/解析失败：把具体报错原因直接显示在卡片里（不跳转、不丢弃已有信息）。
      const reason = err instanceof Error ? err.message : String(err);
      updateLastMessage({
        streaming: false,
        errorText: reason,
        content: `【AI 辨证失败】${reason}\n\n已退回本地检索结果如下：`,
        hits,
        stateSnapshot: { ...afterUser, done: true },
      });
      setState({ ...afterUser, done: true });
      warning('AI 辨证失败：' + reason);
    }
  };

  /** AI 引导 Step1：用户输入 → AI 温和追问最缺的 2–3 个鉴别点（结构化选框）或直接给检索词。 */
  const runAiGuide = async (afterUser: ConsultState, userText: string) => {
    const config = getLLMConfig();
    if (!hasLLMCredentials(config)) {
      await runOffline(afterUser);
      return;
    }
    const llmMessages: LLMMessage[] = [
      { role: 'system', content: buildSystemPrompt() },
      { role: 'user', content: buildAiGuideUserPrompt(userText, afterUser.slots) },
    ];
    appendMessage({ role: 'assistant', content: 'AI 正在了解您的症状...', streaming: true });
    let streamed = '';
    try {
      const fullText = await streamChatCompletion(config, llmMessages, {
        onChunk: (delta) => {
          streamed += delta;
          updateLastMessage({ content: streamed });
        },
      });
      const step = parseAiGuideStep(fullText);
      updateLastMessage({ streaming: false });
      if (!step) {
        // AI 输出不可解析时降级为本地检索，避免卡在“处理中...”。
        const fallback = formatOfflineReply(afterUser, [], buildRetrieveQuery(afterUser));
        updateLastMessage({ content: `${fallback}\n\n【AI 引导解析失败】已退回本地检索模式。` });
        setState({ ...afterUser, done: true });
        return;
      }
      if (step.action === 'ask' && step.questions && step.questions.length > 0) {
        updateLastMessage({ content: '【AI 引导】请补充以下鉴别信息：', questions: step.questions, canSkip: guideRound + 1 >= MAX_GUIDE_ROUNDS });
        setGuideSelections({});
        setState(afterUser);
        return;
      }
      const terms = step.retrieval_terms ?? [];
      await runAiDiagnose(afterUser, terms);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      updateLastMessage({ streaming: false, content: `【AI 引导失败】${reason}`, errorText: reason, canSkip: true });
      warning('AI 引导失败：' + reason);
    }
  };

  /** AI 选框追问「确认并继续」：把点选结果拼成完整回答发给 AI（最多 MAX_GUIDE_ROUNDS 轮）。 */
  const confirmGuideSelections = async (questions: GuideQuestion[]) => {
    if (loading || state.done) return;
    const composed = questions
      .map((q) => {
        const picked = guideSelections[q.id] ?? [];
        return picked.length > 0 ? `${q.label}：${picked.join('、')}` : '';
      })
      .filter(Boolean)
      .join('；');
    appendMessage({ role: 'user', content: composed || '（未补充）' });
    const afterUser = applyUserTurn(state, composed || '补充信息已足够，请直接辨证');
    setState(afterUser);
    setLoading(true);
    setToxicWarning('');
    try {
      if (guideRound + 1 >= MAX_GUIDE_ROUNDS) {
        // 追问轮数用尽：直接进入辨证（AI 检索词 + 本地 RAG）
        const terms = [buildRetrieveQuery(afterUser)].filter((t) => t && t !== '不适');
        await runAiDiagnose(afterUser, terms);
      } else {
        setGuideRound((round) => round + 1);
        await runAiGuide(afterUser, composed || afterUser.chief);
      }
    } finally {
      setLoading(false);
    }
  };

  const sendText = async (rawText: string) => {
    const text = rawText.trim();
    if (!text || loading || state.done) return;
    setInput('');
    setLoading(true);
    setToxicWarning('');
    appendMessage({ role: 'user', content: text });
    const afterUser = applyUserTurn(state, text);
    setState(afterUser);
    try {
      if (mode === 'off') {
        await runOffline(afterUser);
      } else {
        setGuideRound(0);
        await runAiGuide(afterUser, text);
      }
    } finally {
      setLoading(false);
    }
  };

  /** 跳过追问，立即辨证（全分支复位 loading，杜绝卡“处理中...”）。 */
  const skipToDiagnose = async () => {
    if (loading || state.done) return;
    setLoading(true);
    setToxicWarning('');
    appendMessage({ role: 'user', content: '（跳过追问，立即辨证）' });
    try {
      const terms = [buildRetrieveQuery(state)].filter((t) => t && t !== '不适');
      await runAiDiagnose(state, terms);
    } finally {
      setLoading(false);
    }
  };

  const handleRestart = () => {
    setMessages([]);
    setState(createConsultState(mode));
    setGuideRound(0);
    setSelectedChips([]);
    setToxicWarning('');
  };

  const switchMode = (next: 'off' | 'ai') => {
    setMode(next);
    handleRestart();
  };

  const toggleChip = (chip: string) => {
    setSelectedChips((previous) => (previous.includes(chip) ? previous.filter((c) => c !== chip) : [...previous, chip]));
  };

  /** 勾选胶囊批量发送（离线模式）。 */
  const sendChips = async () => {
    if (selectedChips.length === 0 || loading || state.done) return;
    await sendText(selectedChips.join('，'));
    setSelectedChips([]);
  };

  const matchSlots = state.slots ? Object.keys(state.slots).length : 0;
  const totalMatchSlots = getSlots().filter((slot) => slot.match).length;
  const llmConfig = getLLMConfig();
  const onlineReady = hasLLMCredentials(llmConfig);

  return (
    <div className="space-y-6">
      {/* 双模式切换胶囊（去掉令人困惑的三档下拉） */}
      <div className="flex flex-wrap items-center gap-3 p-4 rounded-2xl border border-[#e6e3da] bg-white">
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
          {mode === 'off' ? '快速症状检索与条文对照' : 'AI 主动引导 · 本地真实原文取证 · 同症异方鉴别'}
        </span>
        <div className="flex-1" />
        {!onlineReady && mode === 'ai' && <span className="badge-warning">未配置 LLM，AI 模式将降级为离线检索</span>}
        {state.done && <button onClick={handleRestart} className="btn-secondary">重新问诊</button>}
      </div>

      {/* 已识别症状胶囊标签 */}
      {matchSlots > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-gray-500">已识别：</span>
          {Object.entries(state.slots).map(([key, value]) => (
            <span key={key} className="rounded-full bg-[#eef2e6] px-2.5 py-1 text-xs font-medium text-primary-700">
              {value.label}
            </span>
          ))}
        </div>
      )}

      {toxicWarning && (
        <div className="p-3 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 text-sm" role="alert">
          {toxicWarning}
        </div>
      )}

      {/* 对话区：全幅自然展开（无固定高度小框框），结论用全宽结构化卡片 */}
      <div className="space-y-4">
        {messages.length === 0 && (
          <div className="py-12 text-center text-gray-500">
            <p className="text-lg">开始您的问诊</p>
            <p className="mt-1 text-sm">
              {mode === 'off' ? '点选常用症状或直接输入，输出加权排序后的经典条文与候选方证' : '描述您的症状，AI 将按十问歌温和引导并基于真实原文辨证'}
            </p>
            {mode === 'off' ? (
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {SYMPTOM_CHIPS.map((q) => (
                  <button
                    key={q}
                    onClick={() => toggleChip(q)}
                    className={`rounded-full px-4 py-2 text-sm transition-colors ${selectedChips.includes(q) ? 'bg-primary-600 text-white' : 'bg-primary-100 text-primary-700 hover:bg-primary-200'}`}
                  >
                    {q}
                  </button>
                ))}
                {selectedChips.length > 0 && (
                  <button onClick={() => void sendChips()} className="btn-primary py-2">检索勾选症状</button>
                )}
              </div>
            ) : (
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {['感冒怕冷无汗', '发烧不怕冷口渴', '寒热往来胸胁苦满', '手脚冰凉想睡觉'].map((q) => (
                  <button key={q} onClick={() => void sendText(q)} className="rounded-full bg-primary-100 px-4 py-2 text-sm text-primary-700 transition-colors hover:bg-primary-200">
                    {q}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {messages.map((msg, i) => (
          <div key={i} className={msg.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
            {msg.role === 'user' ? (
              <div className="max-w-[80%] rounded-2xl bg-primary-600 text-white rounded-br-sm px-4 py-3">
                <p className="whitespace-pre-wrap text-sm">{msg.content}</p>
              </div>
            ) : (
              <div className="min-w-0 flex-1 space-y-3">
                {/* AI 追问选框胶囊 */}
                {msg.questions && msg.questions.length > 0 && (
                  <div className="rounded-2xl border border-[#e6e3da] bg-white p-4 shadow-sm">
                    <p className="text-sm text-gray-700 mb-3">{stripDisclaimer(msg.content)}</p>
                    <div className="space-y-3">
                      {(msg.questions as GuideQuestion[]).map((q, qIndex) => {
                        // 偶发纯文本追问：自动降级为纯文本展示
                        if (typeof q === 'string') {
                          return <p key={qIndex} className="text-sm text-gray-600">· {q}</p>;
                        }
                        const isMulti = q.multi === true;
                        const picked = guideSelections[q.id] ?? [];
                        return (
                          <div key={q.id ?? qIndex} className="space-y-2">
                            <div className="text-sm font-medium text-gray-900">{q.label}</div>
                            <div className="flex flex-wrap gap-2">
                              {(q.options ?? []).map((option) => {
                                const active = picked.includes(option);
                                return (
                                  <button
                                    key={option}
                                    onClick={() =>
                                      setGuideSelections((previous) => ({
                                        ...previous,
                                        [q.id ?? qIndex]: isMulti
                                          ? (active ? picked.filter((p) => p !== option) : [...picked, option])
                                          : [option],
                                      }))
                                    }
                                    className={`rounded-full px-3 py-1.5 text-sm transition-colors ${active ? 'bg-primary-600 text-white' : 'bg-[#f0efe9] text-gray-700 hover:bg-primary-100'}`}
                                  >
                                    {option}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div className="mt-3">
                      <button
                        onClick={() => {
                          const questions = (msg.questions as GuideQuestion[]).filter((q) => typeof q !== 'string');
                          void confirmGuideSelections(questions);
                        }}
                        className="btn-primary"
                      >
                        确认并继续
                      </button>
                      {msg.canSkip && (
                        <button
                          onClick={() => void skipToDiagnose()}
                          className="ml-2 rounded-full border border-primary-300 bg-primary-50 px-3 py-2 text-sm font-medium text-primary-700 transition-colors hover:bg-primary-100"
                        >
                          跳过追问，立即辨证
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* 普通回复：Markdown 全幅渲染（不再塞进 75% 窄气泡） */}
                {(!msg.questions || msg.questions.length === 0) && (
                  <div className="rounded-2xl border border-[#e6e3da] bg-white p-4 shadow-sm">
                    {msg.errorText && (
                      <div className="mb-2 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700">
                        AI 调用失败：{msg.errorText}
                      </div>
                    )}
                    <Markdown text={stripDisclaimer(msg.content)} />
                  </div>
                )}

                {/* 全宽结构化结果区：定位卡 → 同症异方对比 → 禁忌边界 → 可点击原文证据 */}
                {msg.stateSnapshot?.six_jing && (
                  <div className="space-y-3">
                    <div className="rounded-2xl border border-primary-200 bg-primary-50 p-4">
                      <div className="text-sm font-semibold text-primary-800 mb-2">辨证定位</div>
                      <div className="text-sm text-gray-800">
                        六经：<strong>{msg.stateSnapshot.six_jing}</strong>　·　
                        表里={msg.stateSnapshot.eight_gang?.biao_li} 寒热={msg.stateSnapshot.eight_gang?.han_re} 虚实={msg.stateSnapshot.eight_gang?.xu_shi} 阴阳={msg.stateSnapshot.eight_gang?.yin_yang}
                      </div>
                      <div className="mt-1 text-sm text-gray-700">病机：{msg.stateSnapshot.bingji || '未定'}</div>
                      {msg.stateSnapshot.candidate_formulas?.length ? (
                        <div className="mt-1 text-sm text-gray-700">
                          候选方证：<strong>{msg.stateSnapshot.candidate_formulas.join('、')}</strong>
                        </div>
                      ) : null}
                      <div className="mt-1 text-xs text-gray-500">置信度：{Math.round((msg.stateSnapshot.confidence ?? 0) * 100)}%</div>
                    </div>

                    {/* 同症异方对比鉴别 */}
                    {msg.differential ? (
                      <div className="rounded-2xl border border-[#e6e3da] bg-white p-4">
                        <div className="text-sm font-semibold text-gray-900 mb-1">同症异方对比鉴别</div>
                        <Markdown text={msg.differential} />
                      </div>
                    ) : null}

                    {/* 禁忌与自检边界 */}
                    {msg.selfCheck ? (
                      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
                        <div className="text-sm font-semibold text-amber-800 mb-1">禁忌与自检边界</div>
                        <Markdown text={msg.selfCheck} />
                      </div>
                    ) : null}

                    {/* 可点击原文证据卡 */}
                    {msg.hits && msg.hits.length > 0 && (
                      <div className="rounded-2xl border border-[#e6e3da] bg-white p-4">
                        <div className="text-sm font-semibold text-gray-900 mb-2">可点击原文证据</div>
                        <div className="space-y-2">
                          {msg.hits.slice(0, 5).map((hit, j) => (
                            <Link
                              key={hit.chunk_id || j}
                              to={buildCitationUrl(hit)}
                              className="block rounded-xl border border-[#eef2e6] bg-[#f8f7f2] p-3 transition-colors hover:border-primary-200"
                            >
                              <div className="text-xs text-gray-500">
                                {hit.source} · {hit.heading}
                              </div>
                              <div className="mt-1 text-sm text-gray-700 line-clamp-2">{String(hit.text || '').slice(0, 120)}</div>
                            </Link>
                          ))}
                        </div>
                      </div>
                    )}

                    {msg.citations && msg.citations.length > 0 && (
                      <details className="rounded-2xl border border-[#e6e3da] bg-white p-4">
                        <summary className="cursor-pointer text-sm font-semibold text-gray-900">
                          可核验引用 ({msg.citations.length})
                        </summary>
                        <div className="mt-2 space-y-1 text-xs text-gray-600">
                          {msg.citations.filter((citation) => citation.verified).map((citation, j) => (
                            <div key={j} className="rounded bg-white/50 p-2">
                              {citation.quote || citation.chunk_id}
                              <div className="mt-1 text-gray-400">
                                chunk_id={citation.chunk_id}
                              </div>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
        <div ref={messagesEndRef} />
      </div>

      <div className="border-t border-[#e6e3da] pt-3">
        {/* 常驻简洁免责提醒 */}
        <p className="mb-2 text-center text-xs text-gray-500">
          内容仅供学习研究参考，不构成诊断、处方或治疗建议，不可替代执业医师面诊；身体不适请及时线下就医。
        </p>
        <div className="flex gap-2">
          <textarea
            id="consult-input"
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void sendText(input);
              }
            }}
            placeholder={state.done ? '问诊已结束，点击「重新问诊」开始新咨询' : '补充症状（如“小便黄”“手脚凉”），Enter 发送'}
            disabled={loading || state.done}
            rows={1}
            className="input resize-none min-h-[48px] max-h-40"
          />
          <button
            onClick={() => void sendText(input)}
            disabled={!input.trim() || loading || state.done}
            className="btn-primary h-12 flex-shrink-0"
          >
            {loading ? '处理中...' : '发送'}
          </button>
        </div>
        <p className="mt-2 text-center text-xs text-gray-500">
          对话轮次：{state.turns} · 已采集槽位：{matchSlots} / {totalMatchSlots} · {state.done ? '已出结论' : '继续追问'}
        </p>
      </div>
    </div>
  );
}
