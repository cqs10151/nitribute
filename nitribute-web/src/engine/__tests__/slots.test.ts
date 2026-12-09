import { beforeAll, describe, expect, it } from 'vitest';
import { extractAllSlots, getSlotDef, matchSlot } from '../slots';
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
});
