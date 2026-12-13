# House PTR fixtures

Each `.pdf` was fetched once from the House Clerk's disclosure host and committed, so the suite
never touches the network. DocIDs, filers and dates are real. Fetch identity used during capture:
`User-Agent: Mozilla/5.0 … FarOut-research/0.1`, one request per 1.1 s.

Source URL shape: `https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/{YYYY}/{DocID}.pdf`.

| File | DocID | Filer | Shape | Notes |
|---|---|---|---|---|
| `ptr-normal.pdf` | [20035807](https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20035807.pdf) | Hon. James French Hill, AR02 | 1 page, one blank-owner `S`, `[ST]` | Self-owned, `$1,001 - $15,000`; the plain electronic form |
| `ptr-derivatives.pdf` | [20033725](https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20033725.pdf) | Hon. Nancy Pelosi, CA11 | 3 pages, 36 rows, four `[OP]` rows, `E` rows | All `SP` (spouse), options with strike/expiry only in the description |
| `ptr-amendment-original.pdf` | [20033758](https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20033758.pdf) | Hon. David Rouzer, NC07 | 1 page, one `S` | `FILINGS: New`, blank transaction ID |
| `ptr-amendment.pdf` | [20033759](https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20033759.pdf) | Hon. David Rouzer, NC07 | 1 page, same row as the original | `FILINGS: Amended`, transaction ID `2000152831` present |
| `ptr-scan.pdf` | [9116257](https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/9116257.pdf) | Hon. Diana Harshbarger, TN01 | 1 page CCITT image | No text layer at all; `needs_ocr` |
| `ptr-encrypted.pdf` | derived from `ptr-normal.pdf` | — | 1 page | Re-encrypted with `pypdf` using a non-empty user password (`secret`, owner `owner-secret`), so the empty-password open fails typed |
| `ptr-malformed.pdf` | derived from `ptr-normal.pdf` | — | truncated | First half of the bytes, so the xref/trailer is gone |

## Case fixtures

`cases.js` holds the offline cases that cover every parser state and every eligibility branch, each
with its own explicit price bar: `high-band`, `ambiguous`, `late`, `non-fit`, plus the recorded
`normal`, `encrypted` and `scan` cases above. Six more cases (`ca-beverage`, `ok-energy`,
`aq-staples`, `in-materials`, `nc-materials`, `ny-financials`) bring the set to ten distinct states;
`ny-financials` uses a member row added to the trimmed MemberData capture. Its page builder reproduces the Clerk header geometry,
so no case needs a network call. `MemberData-ambiguous.xml` is the official capture with a second
exact Hill/AR02 row, which exercises the ambiguous queue branch. `test/house-fixtures.test.js` drives
the whole set through the intake seam and the ledger gate.

DocIDs and filers in the table are real; the synthesized `2004000x` case DocIDs keep offline rows
stable. The PDFs stay the Clerk's; access is personal, non-commercial under 5 U.S.C. app. § 105(c).

Content hashes at capture (SHA-256), so the byte identity is checkable:

```
b8aa269f46aabde60b0ae88ac749d092147e0061a5c853a76e0f4e32a77972a9  ptr-amendment-original.pdf
0a5861a182db417541f62a0179dfbba025d06cf1aa990c4d1931a2076760af1e  ptr-amendment.pdf
8ddf562e617976594595f2e921d63f9aab8dfd898524673d4560dfe495cfd28f  ptr-derivatives.pdf
f2db923ade94a2a311ab92d5060edcaad93a9be826109aa8e0088646d070460c  ptr-normal.pdf
974a902f4dd6fe7eaeba9968d8fd2b70ba0ca8e522116fe5c0bcb1e617b736f5  ptr-scan.pdf
ae3b91a416be6688474ec618f7967558b46e56d5c2672000053a6a3a4293fd4f  ptr-malformed.pdf
64f466955e116ae282a7645ca26fde91a0239e933796d57eb0169327cf305f59  ptr-encrypted.pdf
```

`MemberData.xml` is a trimmed capture of the official
[`clerk.house.gov/xml/lists/MemberData.xml`](https://clerk.house.gov/xml/lists/MemberData.xml)
covering the filers above and the discovery tests' members.
