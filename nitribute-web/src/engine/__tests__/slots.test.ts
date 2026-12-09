import { beforeAll, describe, expect, it } from 'vitest';
import { extractAllSlots, getSlotDef, matchSlot } from '../slots';
import { applyUserTurn, createConsultState, requiredSlots } from '../consult';
import { loadContractsForTests } from '../../test/contracts';

beforeAll(async () => {
  await loadContractsForTests();
});

describe('slots v3：阴性枚举与否定掩码', () => {
  it('阴性枚举值直接返回，不被本槽位否定短语误杀', () => {
    const sweat = getSlotDef('sweat');
    const thirst = getSlotDef('thirst');
    const urine = getSlotDef('urine_stool');
    expect(sweat && matchSlot('无汗', sweat)?.value_id).toBe('wuhan');
    expect(sweat && matchSlot('没有汗', sweat)?.value_id).toBe('wuhan');
    expect(thirst && matchSlot('口不渴', thirst)?.value_id).toBe('buker');
    expect(urine && matchSlot('小便正常', urine)?.value_id).toBe('xiaobian_ke');
  });

  it('「不发热，不恶寒」不得污染 cold_heat', () => {
    const coldHeat = getSlotDef('cold_heat');
    expect(coldHeat && matchSlot('不发热，不恶寒', coldHeat)).toBeNull();
    const updates = extractAllSlots('不发热，不恶寒，头痛');
    expect(updates.cold_heat).toBeUndefined();
    expect(updates.pain?.value_id).toBe('touTeng');
  });

  it('多症状并列抽槽与 eval 期望一致', () => {
    const updates = extractAllSlots('怕冷，无汗，头痛，口不渴，小便正常');
    expect(updates.cold_heat?.value_id).toBe('aishan_wure');
    expect(updates.sweat?.value_id).toBe('wuhan');
    expect(updates.pain?.value_id).toBe('touTeng');
    expect(updates.thirst?.value_id).toBe('buker');
    expect(updates.urine_stool?.value_id).toBe('xiaobian_ke');
  });

  it('口语/阳性词命中，但局部否定前缀跳过', () => {
    const sweat = getSlotDef('sweat');
    expect(sweat && matchSlot('有汗', sweat)?.value_id).toBe('youhan');
    expect(sweat && matchSlot('不出汗', sweat)?.value_id).toBe('wuhan');
    const coldHeat = getSlotDef('cold_heat');
    expect(coldHeat && matchSlot('怕冷', coldHeat)?.value_id).toBe('aishan_wure');
    expect(coldHeat && matchSlot('一阵冷一阵热', coldHeat)?.value_id).toBe('hanre_wanglai');
  });

  it('已采集槽位 first-win，不被后文覆盖', () => {
    const first = extractAllSlots('怕冷，无汗');
    expect(first.cold_heat?.value_id).toBe('aishan_wure');
    expect(first.sweat?.value_id).toBe('wuhan');
    const second = extractAllSlots('口渴，想喝冷水', first);
    // 已采集槽位不被覆盖；新槽位正常补充。
    expect(second.cold_heat?.value_id).toBe('aishan_wure');
    expect(second.sweat?.value_id).toBe('wuhan');
    expect(second.thirst?.value_id).toBe('xihengleng');
  });

  it('寒热同句并见 → 恶寒发热并见，hit_terms 保留全部命中词', () => {
    const coldHeat = getSlotDef('cold_heat');
    const hit = coldHeat && matchSlot('怕冷发烧，无汗', coldHeat);
    expect(hit?.value_id).toBe('aishan_fare');
    expect(hit?.hit_terms).toEqual(expect.arrayContaining(['怕冷', '发烧']));
    // 单一寒象/热象不再误判
    expect(coldHeat && matchSlot('怕冷', coldHeat)?.value_id).toBe('aishan_wure');
    expect(coldHeat && matchSlot('感冒，发高烧，没有汗', coldHeat)?.value_id).toBe('fare_general');
  });

  it('仅通用肯定词命中 → 通用阳性态，不落入 values[0]', () => {
    const thirst = getSlotDef('thirst');
    const coldHeat = getSlotDef('cold_heat');
    const urine = getSlotDef('urine_stool');
    expect(thirst && matchSlot('口渴', thirst)?.value_id).toBe('kouke_general');
    expect(coldHeat && matchSlot('身热', coldHeat)?.value_id).toBe('fare_general');
    // “小便”不得落入 values[0]（大便稀溏）误判
    expect(urine && matchSlot('小便黄', urine)?.value_id).toBe('xiaobian_general');
    // 具体子枚举优先于通用态
    expect(thirst && matchSlot('口渴，想喝冷水', thirst)?.value_id).toBe('xihengleng');
  });

  it('主诉写入 slots，消除 chief 死循环', () => {
    const state = applyUserTurn(createConsultState('off'), '我感冒了，怕冷');
    expect(state.slots.chief).toBeDefined();
    expect(state.slots.chief?.value_id).toBe('chief');
    expect(state.turns).toBe(1);
    expect(requiredSlots(state).map((slot) => slot.key)).not.toContain('chief');
  });
});
