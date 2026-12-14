import { writeFileSync } from "node:fs";
const names = ["deacot2026.zip", "fut_disagg_txt_2026.zip", "fut_fin_txt_2026.zip"];
for (const name of names) {
  const url = `https://www.cftc.gov/files/dea/history/${name}`;
  try {
    const res = await fetch(url, { headers: { "User-Agent": "FarOut/0.2 desk" } });
    const buf = Buffer.from(await res.arrayBuffer());
    console.log(name, res.status, res.headers.get("content-type"), buf.length);
    if (res.status === 200) writeFileSync(`tmp-${name}`, buf);
  } catch (err) { console.log(name, "ERR", err.message); }
}
