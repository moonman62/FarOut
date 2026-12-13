// Read-only member-list probe: fetch the official list, parse it, report. No writes.
import { createHouseTransport, parseMemberData } from "../src/house.js";

try {
  const xml = await createHouseTransport().memberData();
  const members = parseMemberData(xml);
  if (!members.length) throw new Error("The member list parsed to nothing.");
  let repeated = 0;
  for (const member of members) {
    const codes = new Set();
    for (const committee of member.committees) {
      if (codes.has(committee.comcode)) repeated++;
      codes.add(committee.comcode);
    }
  }
  console.log(`members probe ok: ${members.length} members, ${repeated} repeated committee nodes collapsed`);
} catch (err) {
  console.error(`members probe failed: ${err.message}`);
  process.exitCode = 1;
}
