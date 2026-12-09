import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useToaster } from '../components/Toaster';
import {
  createConsultState, applyUserTurn, requiredSlots, buildRetrieveQuery,
  formatAskReply, formatOfflineReply, formatVerifiedReply, neededSlotAsks,
  nextVerifyRound, withRetrieved, buildVerifyProse,
} from '../engine/consult';
import { unifiedSearch, getEntityCache } from '../engine/router';
import { loadOralHints } from '../engine/oral_match';
import { getEvidenceWhitelist, collectDbClauseIds, validateVerifyOutput, needsMoreRounds, buildSystemPrompt, buildUserPrompt } from '../engine/verify';
import { runGuardrails, findToxicMaterials, getToxicNotice } from '../engine/guardrails';
import { getSlots } from '../engine/contracts';
import { verifyCitations, buildCitationUrl, type VerifiedCitation } from '../engine/citation';
import { getLLMConfig, streamChatCompletion, parseVerifyOutput, hasLLMCredentials } from '../services/llm';
import type { ConsultState, EntityCache, OralHints, SearchHit, SlotValue } from '../engine/types';
import type { LLMMessage } from '../services/llm';

interface Message {
  role: 'user' | 'assistant';
  content: string;
  hits?: SearchHit[];
  citations?: VerifiedCitation[];
  stateSnapshot?: ConsultState;
  streaming?: boolean;
  verifyWarnings?: string[];
}

const MAX_FOLLOW_UP_QUESTIONS = 3;

/** 补充线索快捷胶囊：点选后合并状态重新检索（不再重复追问）。 */
const SUPPLEMENT_CHIPS: Array<{ label: string; slot: string; value: SlotValue }> = [
  { label: '+ 有汗', slot: 'sweat', value: { value_id: 'youhan', label: '有汗', hit_terms: ['汗出'] } },
  { label: '+ 无汗', slot: 'sweat', value: { value_id: 'wuhan', label: '无汗', hit_terms: ['无汗'] } },
  { label: '+ 口渴喜冷', slot: 'thirst', value: { value_id: 'xihengleng', label: '喜冷饮', hit_terms: ['喜冷饮'] } },
  { label: '+ 不渴', slot: 'thirst', value: { value_id: 'buker', label: '不渴', hit_terms: ['不渴'] } },
  { label: '+ 头痛身痛', slot: 'pain', value: { value_id: 'shenTeng', label: '身疼', hit_terms: ['身疼'] } },
  { label: '+ 大便秘', slot: 'urine_stool', value: { value_id: 'dabian_bianmi', label: '大便秘结', hit_terms: ['大便秘'] } },
  { label: '+ 便溏', slot: 'urine_stool', value: { value_id: 'dabian_sui', label: '大便稀溏', hit_terms: ['大便稀'] } },
];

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
  const [verifyMode, setVerifyMode] = useState<ConsultState['verifyMode']>('off');
  const [toxicWarning, setToxicWarning] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const entityCacheRef = useRef<EntityCache | null>(null);
  const oralHintsRef = useRef<OralHints | null>(null);
  const clauseIdsRef = useRef<Set<string> | null>(null);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [cache, clauseIds, hints] = await Promise.all([
          getEntityCache(),
          collectDbClauseIds(),
          loadOralHints(),
        ]);
        if (!mounted) return;
        entityCacheRef.current = cache;
        clauseIdsRef.current = clauseIds;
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

  /** 检索 + 组装回复（多轮问诊与补充胶囊共用同一条路径）。 */
  const runConsult = async (afterUser: ConsultState) => {
    const query = buildRetrieveQuery(afterUser);
    const cache = entityCacheRef.current ?? (await getEntityCache());
    const hints = oralHintsRef.current ?? (await loadOralHints());
    const hits = await unifiedSearch(query, 8, cache, { hints });
    const afterRetrieve = withRetrieved(nextVerifyRound(afterUser), hits);
    setState(afterRetrieve);

    const hitText = hits.map((hit) => `${hit.heading}\n${hit.text}`).join('\n');
    const toxicFromEvidence = findToxicMaterials(hitText);
    if (toxicFromEvidence.length > 0) setToxicWarning(getToxicNotice());

    const config = getLLMConfig();
    const onlineReady = hasLLMCredentials(config);
    if (verifyMode === 'off' || !onlineReady) {
      const reply = formatOfflineReply(afterRetrieve, hits, query);
      appendMessage({
        role: 'assistant',
        content: verifyMode !== 'off' && !onlineReady
          ? `${reply}\n\n【在线自证降级】未配置可用 LLM；已退回本地检索模式。`
          : reply,
        hits,
        stateSnapshot: { ...afterRetrieve, done: true },
      });
      setState({ ...afterRetrieve, done: true });
      return;
    }

    const whitelist = getEvidenceWhitelist(hits);
    const clauseIds = clauseIdsRef.current ?? (await collectDbClauseIds());
    const maxRounds = verifyMode === 'deep' ? 3 : 1;
    const llmMessages: LLMMessage[] = [
      { role: 'system', content: buildSystemPrompt() },
      { role: 'user', content: buildUserPrompt(afterRetrieve.chief || query, hits, afterRetrieve.slots, afterRetrieve.verifyRound, maxRounds) },
    ];

    appendMessage({
      role: 'assistant',
      content: `AI 自证中...\n\n在 JSON 结论返回前，不可依据流式片段自行用药。`,
      streaming: true,
    });
    let streamed = '';
    try {
      const fullText = await streamChatCompletion(config, llmMessages, {
        onChunk: (delta) => {
          streamed += delta;
          updateLastMessage({ content: streamed });
        },
      });

      const parsed = parseVerifyOutput(fullText);
      if (!parsed) throw new Error('LLM 未返回可解析 JSON；已退回本地检索结果。');
      const validation = validateVerifyOutput(parsed, whitelist, clauseIds, { round: afterRetrieve.verifyRound, maxRounds });
      if (!validation.ok || !validation.data) {
        throw new Error(validation.reasons.join('；') || 'AI 自证输出非法；已退回本地检索结果。');
      }

      const data = validation.data;
      const generatedProse = buildVerifyProse(data);
      const allowedQuotes = data.citations.map((citation) => citation.quote).filter(Boolean);
      const guardrails = runGuardrails(data.citations, whitelist, clauseIds, generatedProse, { allowQuotes: allowedQuotes });
      if (!guardrails.ok) throw new Error(guardrails.errors.join('；'));

      const verifiedCitations = verifyCitations(data.citations, hits, clauseIds);
      const toxicMaterials = [...new Set([...toxicFromEvidence, ...(data._toxic_materials ?? [])])];
      if (toxicMaterials.length > 0) setToxicWarning(getToxicNotice());

      const snapshotBase: ConsultState = {
        ...afterRetrieve,
        ...data,
        toxic_materials: toxicMaterials,
        verifyError: '',
      };

      if (verifyMode === 'deep' && data.needed_slots.length > 0 && needsMoreRounds(data, afterRetrieve.verifyRound, maxRounds)) {
        const asks = neededSlotAsks(data.needed_slots);
        const askText = asks.length > 0
          ? `【证据不足，仍需追问】${asks.join(' ')}`
          : `【证据不足】置信度仅 ${Math.round(data.confidence * 100)}%，请继续补充四诊信息。`;
        appendMessage({ role: 'assistant', content: formatAskReply(askText) });
        updateLastMessage({
          content: formatAskReply(askText),
          hits,
          citations: [],
          streaming: false,
          verifyWarnings: validation.warnings,
          stateSnapshot: { ...snapshotBase, done: false },
        });
        setState({ ...snapshotBase, done: false });
        return;
      }

      let reply = formatVerifiedReply(data, verifiedCitations.filter((citation) => citation.verified));
      if (verifyMode === 'quick' && data.needed_slots.length > 0) {
        const note = `【证据不足】快速模式只核验 1 轮，仍需追问：${data.needed_slots.slice(0, MAX_FOLLOW_UP_QUESTIONS).join('、')}；深度模式可继续追问。`;
        reply = reply.includes('【免责声明】')
          ? reply.replace('【免责声明】', `${note}\n\n【免责声明】`)
          : `${reply}\n\n${note}`;
      }

      const finalState: ConsultState = { ...snapshotBase, done: true };
      updateLastMessage({
        content: reply,
        hits,
        citations: verifiedCitations,
        streaming: false,
        verifyWarnings: validation.warnings,
        stateSnapshot: finalState,
      });
      setState(finalState);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const fallback = formatOfflineReply(afterRetrieve, hits, query);
      updateLastMessage({
        content: `${fallback}\n\n【在线自证降级】${reason}`,
        hits,
        citations: [],
        streaming: false,
        stateSnapshot: { ...afterRetrieve, done: true, verifyError: reason },
      });
      setState({ ...afterRetrieve, done: true, verifyError: reason });
      warning('AI 自证失败，已退回本地检索模式');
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
    const missing = requiredSlots(afterUser);
    if (missing.length > 0) {
      // 只追问缺失的最核心鉴别点，绝不重复提问已问过（askedSlots）或已采集的槽位。
      const asked = afterUser.askedSlots ?? [];
      const target = missing.find((slot) => !asked.includes(slot.key)) ?? missing[0];
      const ask = `（还差一项）${target.ask || `请补充：${target.name}`}`;
      appendMessage({ role: 'assistant', content: formatAskReply(ask), stateSnapshot: afterUser });
      setState({ ...afterUser, askedSlots: [...asked, target.key] });
      return;
    }

    await runConsult(afterUser);
  };

  /** 快捷按钮：直接基于当前症状给出参考辨证（跳过缺失槽位追问）。 */
  const giveReferenceNow = async () => {
    if (loading || state.done) return;
    setLoading(true);
    setToxicWarning('');
    await runConsult(state);
  };

  /** 补充线索胶囊：合并状态后重新检索并更新辨证参考。 */
  const applySupplement = async (chip: (typeof SUPPLEMENT_CHIPS)[number]) => {
    if (loading || state.done) return;
    if (state.slots[chip.slot]?.value_id === chip.value.value_id) return;
    setLoading(true);
    setToxicWarning('');
    const nextState: ConsultState = { ...state, slots: { ...state.slots, [chip.slot]: chip.value } };
    appendMessage({ role: 'user', content: chip.label });
    await runConsult(nextState);
  };

  const handleRestart = () => {
    setMessages([]);
    setState(createConsultState(verifyMode));
    setToxicWarning('');
  };

  const matchSlots = state.slots ? Object.keys(state.slots).length : 0;
  const totalMatchSlots = getSlots().filter((slot) => slot.match).length;
  const missingSlots = requiredSlots(state);
  const llmConfig = getLLMConfig();
  const onlineReady = hasLLMCredentials(llmConfig);

  return (
    <div className="flex flex-col h-[calc(100vh-200px)] min-h-[500px]">
      <div className="flex flex-wrap items-center gap-3 mb-4 p-4 rounded-2xl border border-[#e6e3da] bg-white">
        <div className="flex items-center gap-2">
          <span className="badge-primary">多轮问诊</span>
          <select
            value={verifyMode}
            onChange={e => setVerifyMode(e.target.value as ConsultState['verifyMode'])}
            className="input px-3 py-1.5 text-sm w-auto"
          >
            <option value="off">离线模式</option>
            <option value="quick">快速自证（1轮）</option>
            <option value="deep">深度核验（3轮）</option>
          </select>
        </div>
        <div className="flex-1" />
        {verifyMode !== 'off' && !onlineReady && (
          <span className="badge-warning">未配置 LLM，将降级为离线检索</span>
        )}
        {verifyMode !== 'off' && onlineReady && (
          <span className="badge-success">在线自证已就绪</span>
        )}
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
        <div className="mb-4 p-3 rounded-lg border border-red-200 bg-red-50 text-red-800 text-sm" role="alert">
          {toxicWarning}
        </div>
      )}

      <div className="flex-1 overflow-y-auto space-y-4 pb-4" ref={messagesEndRef}>
        {messages.length === 0 && (
          <div className="py-12 text-center text-gray-500">
            <p className="text-lg">开始您的问诊</p>
            <p className="mt-1 text-sm">描述您的主要症状，我将按六经/八纲为您辨证参考</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {['感冒怕冷无汗', '发烧不怕冷口渴', '寒热往来胸胁苦满', '手脚冰凉想睡觉'].map(q => (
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
                <span className="inline-block align-middle ml-2 w-4 h-4 border-2 border-primary-500 border-t-transparent rounded-full animate-spin" aria-label="自证中" />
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

              {msg.verifyWarnings && msg.verifyWarnings.length > 0 && (
                <div className="mt-2 p-2 rounded border border-yellow-200 bg-yellow-50 text-xs text-yellow-800">
                  {msg.verifyWarnings.join('\n')}
                </div>
              )}

              {/* 出阶段性结果后：补充线索快捷胶囊 */}
              {msg.role === 'assistant' && msg.hits && msg.hits.length > 0 && !msg.streaming && (
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-gray-400">补充线索：</span>
                  {SUPPLEMENT_CHIPS.filter((chip) => {
                    const current = msg.stateSnapshot?.slots?.[chip.slot];
                    return !current || current.value_id !== chip.value.value_id;
                  }).map((chip) => (
                    <button
                      key={chip.label}
                      onClick={() => void applySupplement(chip)}
                      className="rounded-full border border-primary-200 bg-white px-2.5 py-1 text-xs text-primary-700 transition-colors hover:bg-primary-50"
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
        <div ref={messagesEndRef} />
      </div>

      <div className="border-t border-[#e6e3da] pt-3">
        {/* 常驻简洁免责提醒（不再每气泡重复长段声明） */}
        <p className="mb-2 text-center text-xs text-gray-500">
          内容仅供学习研究参考，不构成诊断、处方或治疗建议，不可替代执业医师面诊；身体不适请及时线下就医。
        </p>
        <div className="flex gap-2">
          <textarea
            ref={inputRef}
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
        <div className="mt-2 flex items-center justify-between gap-2 text-xs text-gray-500">
          <p>
            对话轮次：{state.turns} · 已采集槽位：{matchSlots} / {totalMatchSlots} · {state.done ? '已出结论' : '继续追问'}
          </p>
          {/* 仅当缺失核心鉴别点时提供「直接给出参考辨证」快捷入口 */}
          {missingSlots.length > 0 && !state.done && (
            <button
              onClick={() => void giveReferenceNow()}
              disabled={loading}
              className="shrink-0 rounded-full border border-primary-300 bg-primary-50 px-3 py-1 font-medium text-primary-700 transition-colors hover:bg-primary-100 disabled:opacity-50"
            >
              直接基于当前症状给出参考辨证
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
