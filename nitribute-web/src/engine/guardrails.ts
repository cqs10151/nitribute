// 确定性禁忌护栏（rule ID 与 spec/contraindications.json 严格一致）
import { getContraindications } from './contracts';
import type { Citation, Contraindications, SearchHit } from './types';

export interface GuardrailResult {
  ok: boolean;
  warnings: string[];
  errors: string[];
  toxic_materials: string[];
}

interface CitationLike extends Citation {}

const DOSAGE_RE = /(?<![0-9.])(?:\d+(?:\.\d+)?|\d+\s*[~～～至]\s*\d+)\s*(?:g|克|毫克|mg|ml|毫升)(?![0-9.])/gi;

/**
 * 剂量检测只应命中 AI 新生成的剂量数字；调用方传入 citationQuotes/rawQuoteAllowance
 * 以剔除“原文单位”摘录，避免把合法古籍剂量误判为违规。
 */
export function detectDosageOutput(text: string, allowQuotes: string[] = []): boolean {
  const working = allowQuotes.reduce((acc, quote) => acc.replaceAll(quote, ''), text);
  return DOSAGE_RE.test(working);
}

function hasRule(contra: Contraindications, id: string): boolean {
  return contra.hard_rules.some((rule) => rule.id === id);
}

/** 完整护栏检查：引用白名单 + 数据库 clause 存在性 + 毒性 + 剂量 + 免责声明。 */
export function runGuardrails(
  citations: CitationLike[],
  evidenceWhitelist: Set<string>,
  dbClauseIds: Set<string>,
  outputText: string,
  options: { allowQuotes?: string[] } = {},
): GuardrailResult {
  const contra = getContraindications();
  const warnings: string[] = [];
  const errors: string[] = [];
  const toxicFound: string[] = [];

  if (hasRule(contra, 'no_fabricated_clause')) {
    for (const c of citations) {
      if (c.chunk_id && !evidenceWhitelist.has(c.chunk_id)) {
        errors.push(`引用 chunk_id "${c.chunk_id}" 不在本地检索证据中`);
        continue;
      }
      if (c.clause_id && !dbClauseIds.has(c.clause_id)) {
        errors.push(`引用 clause_id "${c.clause_id}" 在数据库中不存在（疑似编造条文号）`);
      }
    }
  }

  if (hasRule(contra, 'toxic_material_banner')) {
    for (const toxic of contra.toxic_materials) {
      if (outputText.includes(toxic) && !toxicFound.includes(toxic)) {
        toxicFound.push(toxic);
        warnings.push(contra.toxic_notice);
      }
    }
  }

  if (hasRule(contra, 'no_dosage_output') && detectDosageOutput(outputText, options.allowQuotes ?? [])) {
    errors.push('检测到疑似剂量数字输出；仅可保留标注“原文单位”的古籍摘录');
  }

  if (hasRule(contra, 'disclaimer_every_reply') && !outputText.includes('免责声明')) {
    warnings.push('回复缺少 spec 免责声明；UI 层必须强制追加');
  }

  return { ok: errors.length === 0, warnings, errors, toxic_materials: toxicFound };
}

/** 仅做引用白名单核验（轻量版）。 */
export function verifyCitationsOnly(
  citations: CitationLike[],
  evidenceWhitelist: Set<string>,
  dbClauseIds: Set<string>,
): { valid: CitationLike[]; rejected: string[] } {
  const valid: CitationLike[] = [];
  const rejected: string[] = [];
  for (const c of citations) {
    if (c.chunk_id && !evidenceWhitelist.has(c.chunk_id)) {
      rejected.push(`chunk_id "${c.chunk_id}" 不在本地证据白名单`);
      continue;
    }
    if (c.clause_id && !dbClauseIds.has(c.clause_id)) {
      rejected.push(`clause_id "${c.clause_id}" 在数据库中不存在`);
      continue;
    }
    valid.push(c);
  }
  return { valid, rejected };
}

export function getToxicMaterials(): string[] {
  return getContraindications().toxic_materials;
}

export function getToxicNotice(): string {
  return getContraindications().toxic_notice;
}

export function getDisclaimer(): string {
  return getContraindications().disclaimer;
}

export function findToxicMaterials(text: string): string[] {
  return getContraindications().toxic_materials.filter((material) => text.includes(material));
}

export type { SearchHit };
