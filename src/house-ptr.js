// The House PTR document parser. The Clerk prints one fixed form: a `Name`/`Status`/`State-District`
// header, then a ruled table whose column starts come from the printed header, with each row's
// `FILINGS` and `SOURCE OF` fields printed underneath it at the asset column. The parser therefore
// keys on the PDF's own geometry, never on whitespace: a description wraps through the same x-range
// as an asset and would otherwise be read as one.
//
// The parser is pure over the document-text seam's items. It returns rows or a typed rejection; a
// report with no text layer is `needs_ocr`, an electronic report with no rows is `no_rows`.

const DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
// A scanned cell can hold both printed dates in one run, so OCR matches anywhere in the text.
const DATE_LOOSE = /(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})/g;
const BAND = /^\$([\d,]+)\s*-\s*\$?([\d,]+)$/;
const EXACT = /^\$([\d,]+(?:\.\d+)?)$/;
const TICKER = /^[A-Z]{1,5}(?:[./][A-Z]{1,2})?$/;
const CUSIP = /^[A-Z0-9]{9}$/;
const STATE_DISTRICT = /^[A-Z]{2}\d{2}$/;
const BRACKET = /\[([A-Z]{1,2})\]/;
// A generational suffix is not the surname: `Rouzer Jr.` keeps `Rouzer`.
const SUFFIX = /^(jr|sr|ii|iii|iv|v)$/i;

/** Split a printed `Hon. First M. "Nick" Last Jr.` into its identity parts, suffix excluded. */
function filerName(value) {
  const name = String(value).replace(/^Hon\.?\s+/i, "").trim();
  const parts = name.split(/\s+/);
  let suffix = null;
  const tail = parts.at(-1)?.replace(/[.,]/g, "") ?? "";
  if (parts.length > 1 && SUFFIX.test(tail)) suffix = parts.pop().replace(/[.,]/g, "");
  return { name, first: parts.slice(0, -1).join(" "), last: parts.at(-1) ?? "", suffix };
}

const OWNERS = new Map([
  ["", "self"],
  ["SP", "spouse"],
  ["DC", "dependent"],
  ["JT", "joint"]
]);

const TYPES = new Map([
  ["P", { direction: "bullish", kind: "committee_adjacent_buy", verb: "purchase" }],
  ["S", { direction: "bearish", kind: "committee_adjacent_sell", verb: "sale" }],
  ["E", { direction: "neutral", kind: "committee_adjacent_buy", verb: "acquisition" }]
]);

const FILINGS = /^F\s+S\s*:\s*(.*)$/;
const SOURCE_OF = /^S\s+O\s*:\s*(.*)$/;
const DESCRIPTION = /^D\s*:\s*(.*)$/;
const COMMENTS = /^C\s*:\s*(.*)$/;

const sameRow = (a, b) => Math.abs(a.y - b.y) <= 2;

function isoDay(value) {
  const raw = String(value ?? "").trim();
  const match = raw.match(DATE) ?? raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  // A scan can drop the century; two digits are 2000s on a form this recent.
  const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
  const stamp = new Date(Date.UTC(year, month - 1, day));
  if (stamp.getUTCMonth() !== month - 1 || stamp.getUTCDate() !== day) return null;
  return stamp.toISOString().slice(0, 10);
}

function amountOf(value) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  const band = text.match(BAND);
  if (band) return { low: Number(band[1].replace(/,/g, "")), high: Number(band[2].replace(/,/g, "")), exact: false };
  const exact = text.match(EXACT);
  if (exact) {
    const number = Number(exact[1].replace(/,/g, ""));
    return { low: number, high: number, exact: true };
  }
  return { low: null, high: null, exact: false };
}

/** A ticker or CUSIP in the printed parentheses, and the asset-type code in brackets. */
function assetIdentity(asset) {
  const assetType = asset.match(BRACKET)?.[1] ?? null;
  for (const match of asset.matchAll(/\(([A-Za-z0-9./]+)\)/g)) {
    const candidate = match[1].toUpperCase();
    if (TICKER.test(candidate)) return { ticker: candidate, cusip: null, asset_type: assetType };
    if (CUSIP.test(candidate)) return { ticker: null, cusip: candidate, asset_type: assetType };
  }
  return { ticker: null, cusip: null, asset_type: assetType };
}

/** The value printed to the right of a header label on the same line. */
function labelValue(items, label) {
  const source = items.find((item) => item.text === label);
  if (!source) return null;
  const value = items
    .filter((item) => sameRow(item, source) && item.x > source.x + 4)
    .sort((a, b) => a.x - b.x)[0];
  return value?.text ?? null;
}

/**
 * A fuzzy header for a scanned page. OCR mangles the labels ("ASSET" survives, "Transaction" arrives as
 * "TRANS"), so match a normalised prefix over a small vocabulary instead of an exact word. The items are
 * still the page's own, so the bands keep the printed geometry.
 */
// A scanned page has no reliable header line. The PTR is one fixed form, so the column bands fall at
// fixed fractions of the page width; the parser still anchors rows on the printed dates.
// Bands hang off each row's own date anchor instead of a page fraction: OCR puts the header on three
// lines and misplaces two of its labels, so a single header row is not available to measure from.
export function ocrBands(anchor, width) {
  return {
    id: [0, width * 0.12],
    owner: [0, width * 0.12],
    asset: [0, anchor.x - 500],
    type: [anchor.x + 1500, width],
    date: [anchor.x - 120, anchor.x + 400],
    notification: [anchor.x + 400, anchor.x + 900],
    amount: [anchor.x + 900, anchor.x + 1500]
  };
}

const HEADER_TOKENS = {
  owner: ["OWNER", "OFFER", "OWN"],
  asset: ["ASSET", "ASS"],
  id: ["ID"],
  type: ["TRANSACTION", "TRANS", "TYPE"],
  date: ["DATE", "DAT"],
  notification: ["NOTIFICATION", "NOTIF", "NOTIFIED", "NOTI"],
  amount: ["AMOUNT", "AMOU", "AMO"]
};

const normalised = (text) => String(text ?? "").toUpperCase().replace(/[^A-Z]/g, "");

export function fuzzyHeaderColumns(items) {
  const near = (a, b) => Math.abs(a.y - b.y) <= 70;
  // A scan's header spans a few lines, so the row is a y band rather than one line. The owner label is
  // optional: "OFFICE TELEPHONE" sits in the same block and never matches the word "Owner".
  for (const anchor of items) {
    const label = normalised(anchor.text);
    if (!["ASSET", "DATE", "AMOUNT"].some((token) => label.startsWith(token))) continue;
    const band = items.filter((item) => near(item, anchor));
    const pick = (name, { right = false } = {}) => band
      .filter((item) => HEADER_TOKENS[name].some((token) => normalised(item.text).startsWith(token)))
      .filter((item) => !right || item.x > anchor.x)
      .sort((a, b) => a.x - b.x)[0];
    const found = {
      y: anchor.y,
      owner: pick("owner"),
      asset: pick("asset"),
      id: pick("id"),
      type: pick("type"),
      date: pick("date", { right: true }),
      notification: pick("notification"),
      amount: pick("amount"),
      cap: band.filter((item) => normalised(item.text).startsWith("CAP")).sort((a, b) => a.x - b.x)[0] ?? null
    };
    if (found.asset && found.type && found.date && found.notification && found.amount) {
      found.id ??= found.asset;
      found.owner ??= found.asset;
      found.unordered = true;
      return found;
    }
  }
  return null;
}

function headerColumns(items) {
  for (const owner of items.filter((item) => item.text === "Owner")) {
    const asset = items.find((item) => item.text === "Asset" && sameRow(item, owner));
    const id = items.find((item) => item.text === "ID" && sameRow(item, owner));
    const type = items.find((item) => item.text === "Transaction" && sameRow(item, owner));
    const date = items.find((item) => item.text === "Date" && sameRow(item, owner) && item.x > owner.x);
    const notification = items.find((item) => item.text === "Notification" && sameRow(item, owner));
    const amount = items.find((item) => item.text === "Amount" && sameRow(item, owner));
    const cap = items.find((item) => item.text === "Cap." && sameRow(item, owner));
    if (asset && id && type && date && notification && amount) {
      return {
        y: owner.y,
        id,
        owner,
        asset,
        type,
        date,
        notification,
        amount,
        cap: cap ?? null
      };
    }
  }
  return null;
}

/**
 * Bands for a fuzzy header. A scan can print the type column to the right of the date, so the bands are
 * cut at the midpoints of the sorted header positions and the middle three are given back in x order.
 * Every value in those bands identifies itself (a type code, a date, an N/Y), so the order is tolerable.
 */
function bandsBetween(columns) {
  const keys = ["id", "owner", "asset", "type", "date", "notification", "amount"];
  const present = keys.map((key) => columns[key]).filter(Boolean).sort((a, b) => a.x - b.x);
  const edges = present.slice(1).map((item, index) => (present[index].x + item.x) / 2);
  const bounds = [0, ...edges, Number.MAX_SAFE_INTEGER];
  const bands = {};
  for (const [index, key] of keys.entries()) {
    bands[key] = [bounds[index], bounds[index + 1]];
  }
  return bands;
}

const between = (x, low, high) => x > low && x <= high;

/** The x-band of each column, from the printed header's own starts. */
function bandsOf(columns) {
  const starts = [columns.id, columns.owner, columns.asset, columns.type, columns.date, columns.notification, columns.amount]
    .map((item) => item.x);
  const capX = columns.cap?.x ?? columns.amount.x + 90;
  return {
    id: [starts[0] - 6, starts[1] - 6],
    owner: [starts[1] - 8, starts[2] - 6],
    asset: [starts[2] - 8, starts[3] - 6],
    type: [starts[3] - 6, starts[4] - 6],
    date: [starts[4] - 6, starts[5] - 6],
    notification: [starts[5] - 6, starts[6] - 6],
    amount: [starts[6] - 6, capX - 6]
  };
}

const inBand = (item, band) => between(item.x, band[0], band[1]);

function rowFrom({ block, anchor, columns, bands, index, docId, footerY, warnings, ocr = false }) {
  // A photographed row drifts a few pixels between cells, so the same-row test is looser for OCR.
  const onRow = (item) => (ocr ? Math.abs(item.y - anchor.y) <= 12 : sameRow(item, anchor));
  const atAnchor = (band) => block.find((item) => onRow(item) && inBand(item, band));
  // A photographed row drifts too, so its asset and amount window is taller.
  const rowTop = anchor.y - (ocr ? 60 : 14);

  const owner = atAnchor(bands.owner)?.text ?? "";
  const relationship = OWNERS.get(owner.toUpperCase());
  const typeText = atAnchor(bands.type)?.text ?? "";
  const type = typeText.toUpperCase().replace(/\s*\(PARTIAL\)\s*/i, "").trim();
  const tradeDate = isoDay(atAnchor(bands.date)?.text ?? "");
  const notificationDate = isoDay(atAnchor(bands.notification)?.text ?? "");

  // The FILINGS label closes the asset/amount portion of the block; description and comments follow.
  const filingsItem = block.find((item) => inBand(item, bands.asset) && FILINGS.test(item.text));
  const fieldsBottom = filingsItem?.y ?? -Infinity;

  const asset = block
    .filter((item) => inBand(item, bands.asset) && item.y > fieldsBottom && item.y >= rowTop)
    .sort((a, b) => b.y - a.y || a.x - b.x)
    .map((item) => item.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (process.env.PTR_DEBUG) console.error(`DEBUG pre-asset row=${index} asset=${JSON.stringify(asset)}`);
  if (!asset) {
    warnings.push({ code: "row_without_asset", message: `Row ${index} has no asset and was skipped.` });
    return null;
  }

  const amountText = block
    .filter((item) => inBand(item, bands.amount) && item.y > fieldsBottom && item.y >= rowTop)
    .sort((a, b) => b.y - a.y || a.x - b.x)
    .map((item) => item.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const amount = amountOf(amountText);

  const description = block
    .filter((item) => inBand(item, bands.asset) && item.y < fieldsBottom && item.y > footerY)
    .filter((item) => !SOURCE_OF.test(item.text) && !COMMENTS.test(item.text))
    .sort((a, b) => b.y - a.y || a.x - b.x)
    .map((item) => {
      const match = item.text.match(DESCRIPTION);
      return match ? match[1] : item.text;
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  const sourceOf = block.find((item) => inBand(item, bands.asset) && SOURCE_OF.test(item.text))?.text
    .match(SOURCE_OF)?.[1]?.trim() ?? null;
  const comments = block.find((item) => inBand(item, bands.asset) && COMMENTS.test(item.text))?.text
    .match(COMMENTS)?.[1]?.trim() ?? null;

  if (process.env.PTR_DEBUG) console.error(`DEBUG row=${index} anchor=${anchor.x},${anchor.y} asset=${JSON.stringify(asset)} date=${tradeDate} type=${JSON.stringify(type)}`);
  if (!tradeDate) {
    warnings.push({ code: "row_without_date", message: `Row ${index} has no valid transaction date and was skipped.` });
    return null;
  }

  const typeCode = TYPES.get(type);
  if (!typeCode) warnings.push({ code: "unknown_transaction_type", message: `Row ${index} has unknown type "${typeText}".` });
  if (!relationship) warnings.push({ code: "unknown_owner", message: `Row ${index} has unknown owner "${owner}"; treated as self.` });

  const identity = assetIdentity(asset);
  return {
    row_index: index,
    external_id: `${docId}|${index}`,
    accession: docId,
    id: atAnchor(bands.id)?.text ?? null,
    owner,
    relationship: relationship ?? "self",
    asset,
    ticker: identity.ticker,
    cusip: identity.cusip,
    asset_type: identity.asset_type,
    transaction_type: type,
    partial: /\(PARTIAL\)/i.test(typeText),
    direction: typeCode?.direction ?? "neutral",
    kind: typeCode?.kind ?? "committee_adjacent_buy",
    trade_date: tradeDate,
    notification_date: notificationDate,
    amount_text: amountText,
    amount_low: amount.low,
    amount_high: amount.high,
    exact_amount: amount.exact,
    source_of: sourceOf,
    description: description || null,
    comments: comments || null,
    filings: filingsItem?.text.match(FILINGS)?.[1]?.trim() ?? null,
    raw_text: block.map((item) => item.text).join(" | ")
  };
}

/**
 * Parse extracted pages into a document or a typed rejection.
 *
 * @param {{items: {x:number, y:number, text:string}[]}[]} pages
 * @param {{docId:string}} context
 * @returns {{ok:true, document:object} | {ok:false, rejection:{code:string, message:string}, needsOcr?:true}}
 */
export function parsePtrPages(pages, { docId } = {}) {
  if (!docId) throw new Error("The House parser needs a DocID.");
  if (!pages?.length || pages.every((page) => !page.items?.length)) {
    return {
      ok: false,
      needsOcr: true,
      rejection: { code: "needs_ocr", message: "The PDF has no text layer; OCR is needed before parsing." }
    };
  }

  const warnings = [];
  const rows = [];
  let filings = null;
  let rowIndex = 0;

  const first = pages[0].items;
  const rawName = labelValue(first, "Name:");
  const rawStateDistrict = (labelValue(first, "State/District:") ?? "").toUpperCase();
  let filer = null;
  if (rawName) {
    const parsedName = filerName(rawName);
    filer = {
      name: parsedName.name,
      last: parsedName.last,
      first: parsedName.first,
      suffix: parsedName.suffix,
      state_district: STATE_DISTRICT.test(rawStateDistrict) ? rawStateDistrict : null
    };
  } else {
    warnings.push({ code: "missing_filer", message: "The report has no printed filer name." });
  }

  let carried = null;
  for (const page of pages) {
    // A continued scan page has no header of its own: carry the columns a previous page established,
    // and give a scanned page no bands at all — its rows cut their own from the printed date.
    const columns = headerColumns(page.items) ?? fuzzyHeaderColumns(page.items);
    if (columns) carried = columns;
    const usable = columns ?? (page.ocr ? carried : null);
    if (!usable) continue;
    const bands = page.ocr ? null : bandsOf(usable);
    const width = page.ocr ? Math.max(...page.items.map((item) => item.x), 1) : null;
    const anchors = page.items
      .filter((item) => (page.ocr ? new RegExp(DATE_LOOSE.source).test(item.text) : DATE.test(item.text)) && (bands ? inBand(item, bands.date) : true))
      .sort((a, b) => b.y - a.y || a.x - b.x);
    // The asterisk footnote line closes the last row's description; its URL sits in the asset band.
    const footerY = page.items.find((item) => item.text.startsWith("* For the complete list"))?.y ?? -Infinity;

    for (let position = 0; position < anchors.length; position++) {
      const anchor = anchors[position];
      const nextY = anchors[position + 1]?.y ?? -Infinity;
      const block = page.items
        .filter((item) => item.y > nextY && item.y >= anchor.y - 80 && item.y <= anchor.y + 3)
        .sort((a, b) => b.y - a.y || a.x - b.x);
      const row = rowFrom({
        block, anchor, columns: usable, bands: bands ?? ocrBands(anchor, width), index: rowIndex, docId, footerY, warnings,
        ocr: page.ocr === true
      });
      if (!row) continue;
      filings ??= row.filings;
      rows.push(row);
      rowIndex++;
    }
  }

  if (!rows.length) {
    return {
      ok: false,
      rejection: {
        code: "no_rows",
        message: "The PDF has a text layer but no transaction rows; the layout may have changed."
      }
    };
  }

  const filingsValue = filings ?? "";
  if (!filingsValue) warnings.push({ code: "missing_filings", message: "The FILINGS field was not found." });

  return {
    ok: true,
    document: {
      doc_id: docId,
      filings: filingsValue,
      amended: /^amend/i.test(filingsValue),
      filer,
      rows,
      warnings
    }
  };
}
