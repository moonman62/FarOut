# Form 4 fixtures

Every `.xml` here was fetched once from SEC EDGAR and committed, so the suite never touches the network. Accessions, issuers and dates are real. `plain` means the file was not altered; `trimmed` notes a removed unrelated table. Hand-written files are marked.

Fetch identity: `User-Agent: FarOut/0.2 (personal desk; dev@example.com)`.

| File | Accession | Source URL | Shape | Notes |
|---|---|---|---|---|
| `purchase-eltk.xml` | 0001178913-26-005301 | https://www.sec.gov/Archives/edgar/data/1178913/000117891326005301/ | 29 non-derivative `P` rows, plan flag, 10% owner | Eltek Ltd. |
| `sale-cvco.xml` | 0001628280-26-071170 | https://www.sec.gov/Archives/edgar/data/1628280/000162828026071170/ | one non-derivative `S`, no plan | Cavco Industries |
| `joint-amal.xml` | 0000902664-26-004395 | https://www.sec.gov/Archives/edgar/data/1823608/000090266426004395/ | ten reporting owners, one `S` row, empty timeliness | Amalgamated Financial |
| `joint-pershing.xml` | 0001140361-26-042135 | https://www.sec.gov/Archives/edgar/data/1895582/000114036126042135/ | six owners, `S` and `P` in both tables, issuer symbol `N/A` | Pershing Square entities |
| `plan-sale-908devices-0001836988-26-000033.xml` | 0001836988-26-000033 | https://www.sec.gov/Archives/edgar/data/1555279/000183698826000033/form4-12042026_041208.xml | `aff10b5One=1`, one `S` | 908 Devices, director |
| `amendment-gmrs-0001104659-26-134843.xml` | 0001104659-26-134843 | https://www.sec.gov/Archives/edgar/data/1654465/000110465926134843/tm2631245-1_4aseq1.xml | Form 4/A, one `S`, `dateOfOriginalSubmission` | GMR Solutions, withdraws an F row |
| `exercise-sale-htfl.xml` | 0001464521-26-000175 | https://www.sec.gov/Archives/edgar/data/1464521/000146452126000175/ | 10 `S` rows plus `M` exercise rows in both tables | Heartflow |
| `late-note-0001193125-25-220851.xml` | 0001193125-25-220851 | https://www.sec.gov/Archives/edgar/data/1823466/000119312525220851/ | trade 2025-01-06, accepted 2025-09-26, empty `transactionTimeliness` | Late by two-business-day rule; plan-flagged sale |

Hand-written and shaped after real filings:

| File | Purpose |
|---|---|
| `malformed.xml` | Truncated mid-tag; `malformed_xml` |
| `late-flag-explicit.xml` | `sale-cvco.xml` with an explicit `transactionTimeliness` `L`; no recorded M-only late filing turned up with the flag |
| `unknown-code.xml` | One row with code `Q`; `unknown_code` |
| `mixed-unknown.xml` | A valid `P` beside a `Q`; parses with a warning |
| `no-supported-rows.xml` | Only `A` and `F`; `no_supported_rows` |
| `holding-only.xml` | `nonDerivativeHolding`, no transactions; `no_supported_rows` |
| `pre-2023-no-flags.xml` | `schemaVersion` `X0306`, no `aff10b5One`, no timeliness |
| `gmrs-original.xml` | The original the real 4/A restates: an erroneous `F` row plus the unchanged `S` row |
| `withdrawal-original.xml` | Two `S` rows so a 4/A can restate one and withdraw the other |
| `withdrawal-amendment.xml` | 4/A that restates the 92,680-share sale and drops the 40,000-share one |

Absent XML is covered by passing `rawXml: null`; no file is needed.
