// Synthetic extracts only. Both the reader and the reconciliation engine receive
// the same text. No document contains a computed verdict or an inclusion flag.
// Every extract starts with the borrower, contract, tranche and currency checked by readDocument.
const header = '借款人 甲项目公司｜合同 贷款 A｜分项 01｜币种 人民币';

// Freeze the extract with its locator so readers can trace each figure to its source.
function source(id, title, locator, ...lines) {
  return Object.freeze({ id, title, locator, text: [header, ...lines].join('\n') });
}

// Cases copy selected records from this catalog before applying changes such as a partial draw.
export const DOCUMENTS = Object.freeze({
  // M01 reports CNY 35 million and cites cell D8 in the financing ledger.
  M01: source(
    'M01',
    '项目融资送审稿',
    '第 2 页 · 第 4 行',
    '截至 2026-06-30 日终，未偿本金 3,500 万元。数据摘自融资台账 D8。',
  ),
  // M02 supplies the ledger totals behind M01. Both documents rely on the same underlying claim.
  M02: source(
    'M02',
    '融资台账',
    '借款明细 · D8',
    'A8 日期 2026-06-30｜B8 当月提款 2,000 万元｜C8 当月还本 500 万元｜D8 期末本金 3,500 万元',
  ),
  // M03 carries the bank's May closing principal forward as June's opening balance.
  M03: source(
    'M03',
    '五月银行贷款明细',
    '第 1 页 · 第 16 行',
    '2026-05-31 日终｜期末本金 20,000,000.00 元',
  ),
  // M04 establishes that CNY 15 million settled on June 5.
  M04: source(
    'M04',
    '银行放款回单',
    '第 1 页 · 第 3 行',
    '流水 T-605｜结算日 2026-06-05｜放款本金 15,000,000.00 元',
  ),
  // M05 splits a CNY 5.3 million payment into 5 million principal and 0.3 million interest.
  M05: source(
    'M05',
    '银行还本付息明细',
    '第 1 页 · 第 5–6 行',
    '流水 P-618｜结算日 2026-06-18｜本息合计 530 万元',
    '其中还本 500 万元｜利息 30 万元',
  ),
  // M06 supplies a request ID to trace. An application alone cannot increase principal.
  M06: source(
    'M06',
    '提款申请书',
    '第 1 页 · 第 2 行',
    '申请编号 R-629｜申请日 2026-06-29｜申请提款 500 万元',
  ),
  // M07 links that request to the June 30 settlement. The partial case changes only its amount.
  M07: source(
    'M07',
    '银行放款回单',
    '第 1 页 · 第 3 行',
    '流水 T-630｜结算日 2026-06-30｜放款本金 5,000,000.00 元｜关联申请 R-629',
  ),
  // M08 covers both pages of June activity and corroborates each independently counted receipt.
  M08: source(
    'M08',
    '六月银行贷款明细',
    '第 1–2 页 · 交易及期末栏',
    '第 1 页 / 共 2 页｜期间 2026-06-01 至 2026-06-30｜期初本金 20,000,000.00 元',
    '流水 T-605｜结算日 2026-06-05｜放款本金 15,000,000.00 元',
    '流水 P-618｜结算日 2026-06-18｜归还本金 5,000,000.00 元',
    '第 2 页 / 共 2 页',
    '流水 T-630｜结算日 2026-06-30｜放款本金 5,000,000.00 元｜关联申请 R-629',
    '2026-06-30 日终｜期末本金 35,000,000.00 元',
  ),
  // M09 settles the same request in July, past the June cutoff.
  M09: source(
    'M09',
    '银行放款回单',
    '第 1 页 · 第 3 行',
    '流水 T-702｜结算日 2026-07-02｜放款本金 5,000,000.00 元｜关联申请 R-629',
  ),
  // M10 covers all of June. Its CNY 30 million closing balance still conflicts with the claim.
  M10: source(
    'M10',
    '六月银行贷款明细',
    '第 1–2 页 · 交易及期末栏',
    '第 1 页 / 共 2 页｜期间 2026-06-01 至 2026-06-30｜期初本金 20,000,000.00 元',
    '流水 T-605｜结算日 2026-06-05｜放款本金 15,000,000.00 元',
    '流水 P-618｜结算日 2026-06-18｜归还本金 5,000,000.00 元',
    '第 2 页 / 共 2 页',
    '2026-06-30 日终｜期末本金 30,000,000.00 元',
  ),
});
