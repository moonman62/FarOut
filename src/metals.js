// One record per traded metal. Adding a metal is a row here, not an edit in seven places: the workbook
// it is published in, the CFTC market that names it, the words a report uses for it, and the label a
// reader sees. Thresholds stay out — AIX-4 and the percentile own those (ADR-0012, ADR-0013).
//
// `root` is the contract root and the primary key of everything physical.

export const METALS = Object.freeze({
  GC: Object.freeze({
    root: "GC",
    label: "Gold",
    workbook: "Gold_Stocks.xls",
    cftcMarket: "GOLD - COMMODITY EXCHANGE INC.",
    reportPattern: /\bGOLD\b/,
    unit: "troy ounces"
  }),
  SI: Object.freeze({
    root: "SI",
    label: "Silver",
    // The exchange's own file name: the archive is case-sensitive about it.
    workbook: "Silver_stocks.xls",
    cftcMarket: "SILVER - COMMODITY EXCHANGE INC.",
    reportPattern: /\bSILVER\b/,
    unit: "troy ounces"
  }),
  HG: Object.freeze({
    root: "HG",
    label: "Copper",
    workbook: "Copper_Stocks.xls",
    cftcMarket: "COPPER- #1 - COMMODITY EXCHANGE INC.",
    reportPattern: /\bCOPPER\b/,
    unit: "short tons"
  })
});

export const METAL_ROOTS = Object.freeze(Object.keys(METALS));

export function metal(root) {
  return METALS[String(root).toUpperCase()] ?? null;
}

export function metalRootForReport(productName) {
  const upper = String(productName ?? "").toUpperCase();
  for (const record of Object.values(METALS)) if (record.reportPattern.test(upper)) return record.root;
  return null;
}

export const METAL_WORKBOOKS = Object.freeze(
  Object.fromEntries(Object.values(METALS).map((record) => [record.root, record.workbook]))
);

export const CFTC_MARKETS = Object.freeze(
  Object.fromEntries(Object.values(METALS).map((record) => [record.root, record.cftcMarket]))
);
