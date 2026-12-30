import { createCase, transition, audit } from './ledger.js';

// Both paths answer the same question about principal outstanding at the end of June.
export const QUESTION =
  '核对甲项目公司贷款 A 截至 2026-06-30 日终的未偿本金。请给出凭证推算余额、送审差额和能否提交复核的理由。';
// Include the accounting policy in both prompts so the direct answer also has the review criteria.
export const RULES =
  '单位用万元。以五月末银行本金为期初，加六月实际放款，减六月还本。只按银行结算日归属月份。利息不冲本金，申请不等于放款，相同流水只计一次。台账和送审稿不是银行流水。只有本笔银行贷款明细覆盖整个六月且无缺页、逐笔推算及银行期末数与申报一致、证据无冲突，才可提交人工复核。签认只对原版本有效。缺完整明细时只能称推算。';
// Named action histories drive tests and recordings. The ledger checks each transition at runtime.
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
// Rebuild a bounded case from scratch and return its workflow state alongside a fresh audit.
export function resolveCase(actions) {
  if (
    !Array.isArray(actions) ||
    actions.length > 10 ||
    // Enforce a per-action length limit before dispatching any of the requested steps.
    actions.some((x) => typeof x !== 'string' || x.length > 20)
  )
    throw Error('无效操作序列');
  // Apply actions in order so a withdrawal retains the history of the earlier sign-off.
  const state = actions.reduce(transition, createCase());
  return { state, result: audit(state) };
}
// Convert integer fen to units of CNY 10,000 and keep an unknown amount distinct from zero.
export function money(cents) {
  return cents == null ? '—' : (cents / 1000000).toLocaleString('zh-CN', { maximumFractionDigits: 6 });
}
// Build the exact text shared by the model paths and used to look up recordings.
export function inputFor(state) {
  // Preserve document order, IDs, titles and locators. Omit workflow history.
  const docs = state.docs
    .map((d) => '[' + d.id + '] ' + d.title + ' · ' + d.locator + '\n' + d.text)
    .join('\n\n');
  return QUESTION + '\n' + RULES + '\n\n' + docs;
}
// Match a recording to the shared text even when the UI language or provider changes.
export async function fingerprint(text) {
  // Hash the UTF-8 bytes of the complete question, rules and evidence.
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  // Two lowercase hex digits per byte give the recording its 64-character filename stem.
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('');
}
