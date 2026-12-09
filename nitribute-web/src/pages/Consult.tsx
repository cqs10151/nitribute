import { useEffect, useRef, useState } from 'react';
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
import { getDisclaimer, getSlots } from '../engine/contracts';
import { verifyCitations, buildCitationUrl, type VerifiedCitation } from '../engine/citation';
import { getLLMConfig, streamChatCompletion, parseVerifyOutput, hasLLMCredentials } from '../services/llm';
import type { ConsultState, EntityCache, OralHints, SearchHit } from '../engine/types';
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
      const ask = `（还差一项）${missing[0].ask || `请补充：${missing[0].name}`}`;
      appendMessage({ role: 'assistant', content: formatAskReply(ask), stateSnapshot: afterUser });
      setState(afterUser);
      setLoading(false);
      return;
    }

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
      setLoading(false);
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
      content: `AI 自证中...\n\n${getDisclaimer()}\n\n在 JSON 结论返回前，不可依据流式片段自行用药。`,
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
        setLoading(false);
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

  const handleRestart = () => {
    setMessages([]);
    setState(createConsultState(verifyMode));
    setToxicWarning('');
  };

  const matchSlots = state.slots ? Object.keys(state.slots).length : 0;
  const totalMatchSlots = getSlots().filter((slot) => slot.match).length;
  const llmConfig = getLLMConfig();
  const onlineReady = hasLLMCredentials(llmConfig);

  return (
    <div className="flex flex-col h-[calc(100vh-200px)] min-h-[500px]">
      <div className="flex flex-wrap items-center gap-3 mb-4 p-4 bg-white rounded-xl border border-gray-200">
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

      {toxicWarning && (
        <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg text-red-800 text-sm" role="alert">
          {toxicWarning}
        </div>
      )}

      <div className="flex-1 overflow-y-auto space-y-4 pb-4" ref={messagesEndRef}>
        {messages.length === 0 && (
          <div className="text-center py-12 text-gray-500">
            <svg className="w-16 h-16 mx-auto text-gray-300 mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" /></svg>
            <p className="text-lg">开始您的问诊</p>
            <p className="mt-1 text-sm">描述您的主要症状，我将按六经/八纲为您辨证参考</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {['感冒怕冷无汗', '发烧不怕冷口渴', '寒热往来胸胁苦满', '手脚冰凉想睡觉'].map(q => (
                <button key={q} onClick={() => void sendText(q)} className="px-4 py-2 bg-primary-100 text-primary-700 rounded-full text-sm hover:bg-primary-200 transition">
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg, i) => (
          <div key={i} className={`flex gap-3 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[75%] rounded-2xl px-4 py-3 ${msg.role === 'user' ? 'bg-primary-600 text-white rounded-br-sm' : 'bg-gray-100 text-gray-900 rounded-bl-sm'}`}>
              <p className="whitespace-pre-wrap text-sm">{msg.content}</p>
              {msg.streaming && (
                <span className="inline-block align-middle ml-2 w-4 h-4 border-2 border-primary-500 border-t-transparent rounded-full animate-spin" aria-label="自证中" />
              )}

              {msg.stateSnapshot?.six_jing && (
                <div className="mt-2 p-2 bg-primary-50 rounded text-xs">
                  <div><strong>六经：</strong>{msg.stateSnapshot.six_jing}</div>
                  <div><strong>八纲：</strong>表里{msg.stateSnapshot.eight_gang?.biao_li} 寒热{msg.stateSnapshot.eight_gang?.han_re} 虚实{msg.stateSnapshot.eight_gang?.xu_shi} 阴阳{msg.stateSnapshot.eight_gang?.yin_yang}</div>
                  <div><strong>病机：</strong>{msg.stateSnapshot.bingji}</div>
                  {msg.stateSnapshot.candidate_formulas?.length ? <div><strong>候选方证：</strong>{msg.stateSnapshot.candidate_formulas.join('、')}</div> : null}
                  <div><strong>置信度：</strong>{Math.round((msg.stateSnapshot.confidence ?? 0) * 100)}%</div>
                </div>
              )}

              {msg.citations && msg.citations.length > 0 && (
                <details className="mt-2">
                  <summary className="text-xs text-gray-500 cursor-pointer">可核验引用 ({msg.citations.length})</summary>
                  <div className="mt-1 space-y-1 max-h-60 overflow-y-auto">
                    {msg.citations.map((citation, j) => {
                      const url = citation.matched_hit ? buildCitationUrl(citation.matched_hit) : null;
                      return (
                        <div key={j} className="text-xs text-gray-600 bg-white/50 p-2 rounded">
                          {url ? (
                            <a href={url} className="font-medium text-primary-600 hover:underline">
                              {citation.quote || citation.chunk_id} →
                            </a>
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
                  <summary className="text-xs text-gray-500 cursor-pointer">展开检索证据 ({msg.hits.length} 条)</summary>
                  <div className="mt-1 space-y-1 max-h-60 overflow-y-auto">
                    {msg.hits.slice(0, 5).map((hit, j) => (
                      <div key={j} className="text-xs text-gray-600 bg-white/50 p-2 rounded">
                        <span className="font-medium">{hit.source}</span> · {hit.heading}{' '}
                        <a href={buildCitationUrl(hit)} className="text-primary-600 hover:underline">溯源</a>
                      </div>
                    ))}
                  </div>
                </details>
              )}

              {msg.verifyWarnings && msg.verifyWarnings.length > 0 && (
                <div className="mt-2 p-2 bg-yellow-50 border border-yellow-200 rounded text-xs text-yellow-800">
                  {msg.verifyWarnings.join('\n')}
                </div>
              )}
            </div>
          </div>
        ))}
        <div ref={messagesEndRef} />
      </div>

      <div className="border-t border-gray-200 pt-4">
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
            className="flex-1 input resize-none min-h-[48px] max-h-40"
          />
          <button
            onClick={() => void sendText(input)}
            disabled={!input.trim() || loading || state.done}
            className="btn-primary h-12 flex-shrink-0"
          >
            {loading ? '处理中...' : '发送'}
          </button>
        </div>
        <p className="mt-2 text-xs text-gray-500 text-center">
          当前轮次：{state.verifyRound} / {verifyMode === 'deep' ? 3 : 1} · 已采集槽位：{matchSlots} / {totalMatchSlots} · {state.done ? '已出结论' : '继续追问'}
        </p>
      </div>
    </div>
  );
}
