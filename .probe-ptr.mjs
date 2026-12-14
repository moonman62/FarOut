import { parsePtrPages } from "./src/house-ptr.js";
const item = (x, y, text) => ({ x, y, text, confidence: 80 });
const header = [item(10, -100, "ID"), item(60, -100, "OWNER"), item(150, -100, "ASSET"), item(300, -100, "TRANSACTION"), item(400, -100, "DATE"), item(520, -100, "NOTIFICATION"), item(700, -100, "AMOUNT")];
const page = { ocr: true, items: [...header, item(150, -200, "GOLD"), item(400, -200, "01/02/2026")] };
const r = parsePtrPages([page], { docId: "1" });
console.log("ok:", r.ok, "code:", r.rejection?.code, "rows:", r.document?.rows?.length ?? 0);
