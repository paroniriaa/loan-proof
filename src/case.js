import { createCase, transition, audit } from './ledger.js';

export const QUESTION =
  '核对甲项目公司贷款 A 截至 2026-06-30 日终的未偿本金。请给出凭证推算余额、送审差额和能否提交复核的理由。';
export const RULES =
  '单位用万元。以五月末银行本金为期初，加六月实际放款，减六月还本。只按银行结算日归属月份。利息不冲本金，申请不等于放款，相同流水只计一次。台账和送审稿不是银行流水。只有本笔银行贷款明细覆盖整个六月且无缺页、逐笔推算及银行期末数与申报一致、证据无冲突，才可提交人工复核。签认只对原版本有效。缺完整明细时只能称推算。';
export const ROUTES = {
  initial: [],
  receipt: ['addReceipt'],
  complete: ['addReceipt', 'trySubmit', 'addStatement'],
  signed: ['addReceipt', 'trySubmit', 'addStatement', 'sign'],
  withdrawn: ['addReceipt', 'trySubmit', 'addStatement', 'sign', 'withdraw'],
  july: ['july'],
  partial: ['partial'],
};
// The caller may request a path, never supply approval flags, raw prompts or documents.
export function resolveCase(actions) {
  if (
    !Array.isArray(actions) ||
    actions.length > 10 ||
    actions.some((x) => typeof x !== 'string' || x.length > 20)
  )
    throw Error('无效操作序列');
  const state = actions.reduce(transition, createCase());
  return { state, result: audit(state) };
}
export function money(cents) {
  return cents == null ? '—' : (cents / 1000000).toLocaleString('zh-CN', { maximumFractionDigits: 6 });
}
export function inputFor(state) {
  const docs = state.docs
    .map((d) => '[' + d.id + '] ' + d.title + ' · ' + d.locator + '\n' + d.text)
    .join('\n\n');
  return QUESTION + '\n' + RULES + '\n\n' + docs;
}
export async function fingerprint(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('');
}
