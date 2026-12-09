import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useToaster } from '../components/Toaster';
import {
  createConsultState, applyUserTurn, buildRetrieveQuery,
  formatOfflineReply, formatVerifiedReply, buildAiGuideUserPrompt, buildAiFinalUserPrompt,
  parseAiGuideStep,
} from '../engine/consult';
import { unifiedSearch, getEntityCache } from '../engine/router';
import { loadOralHints } from '../engine/oral_match';
import { collectDbClauseIds, validateVerifyOutput, buildSystemPrompt, extractJsonFromText } from '../engine/verify';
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
  questions?: string[];
  canSkip?: boolean;
}

/** 离线模式一键点选的常用症状胶囊。 */
const SYMPTOM_CHIPS = ['怕冷', '发热', '无汗', '有汗', '寒热往来', '口渴', '胸胁苦满', '手脚冰凉'];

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

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const appendMessage = (message: Message) => setMessages((previous) => [...previous, message]);
  const updateLastMessage = (patch: Partial<Message>) => {
    setMessages((previous) => previous.map((item, index) => (index === previous.length - 1 ? { ...item, ...patch } : item)));
  };

  /** 判断候选方剂是否确实包含峻烈药材（只对 AI 重点推荐的方查成分，避免召回偶然命中就报警）。 */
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
        stateSnapshot: finalState,
      });
      setState(finalState);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const fallback = formatOfflineReply(afterUser, hits, evidenceQuery);
      updateLastMessage({
        content: `${fallback}\n\n【AI 辨证降级】${reason}`,
        hits,
        streaming: false,
        stateSnapshot: { ...afterUser, done: true },
      });
      setState({ ...afterUser, done: true });
      warning('AI 辨证失败，已退回本地检索模式');
    }
  };

  /** AI 引导 Step1：用户首句 → AI 识别口语并温和追问最缺的 2–3 个鉴别点（或直接给检索词）。 */
  const runAiGuide = async (afterUser: ConsultState, userText: string, forceDiagnose = false) => {
    const config = getLLMConfig();
    if (!hasLLMCredentials(config)) {
      await runOffline(afterUser);
      return;
    }
    const llmMessages: LLMMessage[] = [
      { role: 'system', content: buildSystemPrompt() },
      { role: 'user', content: buildAiGuideUserPrompt(userText, afterUser.slots) },
    ];
    appendMessage({ role: 'assistant', content: forceDiagnose ? '正在直接辨证...' : 'AI 正在了解您的症状...', streaming: true });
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
        updateLastMessage({ content: `【AI 引导】${step.questions.join(' / ')}`, questions: step.questions, canSkip: true });
        setState(afterUser);
        return;
      }
      const terms = step.retrieval_terms ?? [];
      await runAiDiagnose(afterUser, terms);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      updateLastMessage({ streaming: false, content: `【AI 引导失败】${reason}\n\n可点击「跳过追问，立即辨证」直接进入本地检索。`, canSkip: true });
      warning('AI 引导失败：' + reason);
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
        await runAiGuide(afterUser, text);
      }
    } finally {
      setLoading(false);
    }
  };

  /** 跳过追问，立即辨证（彻底修复旧版按钮卡在“处理中...”：走本地检索 + AI 自证，任何分支都复位 loading）。 */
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

  /** 补充线索胶囊：合并状态后重新检索。 */
  const applySupplement = async (chip: { label: string; slot: string; value: NonNullable<ConsultState['slots'][string]> }) => {
    if (loading || state.done) return;
    if (state.slots[chip.slot]?.value_id === chip.value.value_id) return;
    setLoading(true);
    setToxicWarning('');
    const nextState: ConsultState = { ...state, slots: { ...state.slots, [chip.slot]: chip.value } };
    appendMessage({ role: 'user', content: chip.label });
    setState(nextState);
    try {
      if (mode === 'off') {
        await runOffline(nextState);
      } else {
        const terms = [buildRetrieveQuery(nextState)].filter((t) => t && t !== '不适');
        await runAiDiagnose(nextState, terms);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleRestart = () => {
    setMessages([]);
    setState(createConsultState(mode));
    setToxicWarning('');
  };

  const switchMode = (next: 'off' | 'ai') => {
    setMode(next);
    handleRestart();
  };

  const matchSlots = state.slots ? Object.keys(state.slots).length : 0;
  const totalMatchSlots = getSlots().filter((slot) => slot.match).length;
  const llmConfig = getLLMConfig();
  const onlineReady = hasLLMCredentials(llmConfig);

  return (
    <div className="flex flex-col h-[calc(100vh-200px)] min-h-[500px]">
      {/* 双模式切换胶囊（去掉令人困惑的三档下拉） */}
      <div className="mb-4 flex flex-wrap items-center gap-3 p-4 rounded-2xl border border-[#e6e3da] bg-white">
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
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="text-xs text-gray-500">已识别：</span>
          {Object.entries(state.slots).map(([key, value]) => (
            <span key={key} className="rounded-full bg-[#eef2e6] px-2.5 py-1 text-xs font-medium text-primary-700">
              {value.label}
            </span>
          ))}
        </div>
      )}

      {toxicWarning && (
        <div className="mb-4 p-3 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 text-sm" role="alert">
          {toxicWarning}
        </div>
      )}

      <div className="flex-1 overflow-y-auto space-y-4 pb-4" ref={messagesEndRef}>
        {messages.length === 0 && (
          <div className="py-12 text-center text-gray-500">
            <p className="text-lg">开始您的问诊</p>
            <p className="mt-1 text-sm">
              {mode === 'off' ? '点选常用症状或直接输入，输出加权排序后的经典条文与候选方证' : '描述您的症状，AI 将按十问歌温和引导并基于真实原文辨证'}
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {mode === 'off'
                ? SYMPTOM_CHIPS.map((q) => (
                    <button key={q} onClick={() => void sendText(q)} className="rounded-full bg-primary-100 px-4 py-2 text-sm text-primary-700 transition-colors hover:bg-primary-200">
                      {q}
                    </button>
                  ))
                : ['感冒怕冷无汗', '发烧不怕冷口渴', '寒热往来胸胁苦满', '手脚冰凉想睡觉'].map((q) => (
                    <button key={q} onClick={() => void sendText(q)} className="rounded-full bg-primary-100 px-4 py-2 text-sm text-primary-700 transition-colors hover:bg-primary-200">
                      {q}
                    </button>
                  ))}
            </div>
          </div>
        )}

        {messages.map((msg, i) => (
          <div key={i} className={`flex gap-3 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[75%] rounded-2xl px-4 py-3 ${msg.role === 'user' ? 'bg-primary-600 text-white rounded-br-sm' : 'bg-gray-100 text-gray-900 rounded-bl-sm'}`}>
              <p className="whitespace-pre-wrap text-sm">{stripDisclaimer(msg.content)}</p>
              {msg.streaming && (
                <span className="inline-block align-middle ml-2 w-4 h-4 border-2 border-primary-500 border-t-transparent rounded-full animate-spin" aria-label="处理中" />
              )}

              {msg.stateSnapshot?.six_jing && (
                <div className="mt-2 p-2 rounded bg-primary-50 text-xs">
                  <div><strong>六经：</strong>{msg.stateSnapshot.six_jing}</div>
                  <div><strong>八纲：</strong>表里{msg.stateSnapshot.eight_gang?.biao_li} 寒热{msg.stateSnapshot.eight_gang?.han_re} 虚实{msg.stateSnapshot.eight_gang?.xu_shi} 阴阳{msg.stateSnapshot.eight_gang?.yin_yang}</div>
                  <div><strong>病机：</strong>{msg.stateSnapshot.bingji}</div>
                  {msg.stateSnapshot.candidate_formulas?.length ? <div><strong>候选方证：</strong>{msg.stateSnapshot.candidate_formulas.join('、')}</div> : null}
                  <div><strong>置信度：</strong>{Math.round((msg.stateSnapshot.confidence ?? 0) * 100)}%</div>
                </div>
              )}

              {msg.citations && msg.citations.length > 0 && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-gray-500">可核验引用 ({msg.citations.length})</summary>
                  <div className="mt-1 space-y-1 max-h-60 overflow-y-auto">
                    {msg.citations.map((citation, j) => {
                      const url = citation.matched_hit ? buildCitationUrl(citation.matched_hit) : null;
                      return (
                        <div key={j} className="rounded bg-white/50 p-2 text-xs text-gray-600">
                          {url ? (
                            <Link to={url} className="font-medium text-primary-600 hover:underline">
                              {citation.quote || citation.chunk_id} →
                            </Link>
                          ) : (
                            <span className="text-gray-500">引用未通过核验，不提供跳转：{citation.quote || citation.chunk_id}</span>
                          )}
                          <div className="mt-1 text-gray-400">
                            chunk_id={citation.chunk_id}{citation.clause_id ? ` · clause_id=${citation.clause_id}` : ''}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </details>
              )}

              {msg.hits && msg.hits.length > 0 && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-gray-500">展开检索证据 ({msg.hits.length} 条)</summary>
                  <div className="mt-1 space-y-1 max-h-60 overflow-y-auto">
                    {msg.hits.slice(0, 5).map((hit, j) => (
                      <div key={j} className="rounded bg-white/50 p-2 text-xs text-gray-600">
                        <span className="font-medium">{hit.source}</span> · {hit.heading}{' '}
                        <Link to={buildCitationUrl(hit)} className="text-primary-600 hover:underline">溯源</Link>
                      </div>
                    ))}
                  </div>
                </details>
              )}

              {/* AI 引导追问后：跳过按钮 */}
              {msg.canSkip && !state.done && (
                <button
                  onClick={() => void skipToDiagnose()}
                  className="mt-3 rounded-full border border-primary-300 bg-primary-50 px-3 py-1.5 text-xs font-medium text-primary-700 transition-colors hover:bg-primary-100"
                >
                  跳过追问，立即辨证
                </button>
              )}
            </div>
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
            placeholder={state.done ? '问诊已结束，点击「重新问诊」开始新咨询' : '描述症状（Enter 发送，Shift+Enter 换行）...'}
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
