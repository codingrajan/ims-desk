# GST rules the code assumes

Checked on 22 December 2026. This is not tax advice, and rules change. "Official" means a government page or document was
opened and read. "Secondary" means an article or other people's code.

| Rule in the code | Status | Source |
|---|---|---|
| Coal (HSN 2701) is taxed at 18%, with no compensation cess, from 22 September 2025. The made-up sample invoices use this. | Confirmed | Notification 9/2025-Central Tax (Rate) and 02/2025-Compensation Cess (Rate), both 17 September 2025; [West Bengal rate chart, 16 April 2026](https://comtax.wb.gov.in/GST/GST_PPU/CONSOLIDATED%20GST%20RATE%20CHART%20OF%20GOODS_20260416.pdf) (official) |
| An invoice with no action is treated as accepted when GSTR-2B is generated, on the 14th of the next month. For quarterly filers it is the 14th after the quarter. | Confirmed | [GST portal help: IMS questions](https://tutorial.gst.gov.in/userguide/returns/FAQ_IMS_Dashboard.htm) (official) |
| A credit note can stay pending for one tax period only | Confirmed, but the real rule is wider. From the October 2025 period it also covers some amendments to invoices, debit notes and credit notes. | [GSTN advisory, 23 September 2025](https://www.mahagst.gov.in/public/uploads/gstnadvisory/1760528794_371%20Advisory%20New%20Changes%20in%20Invoice%20Management%20System%20(IMS).pdf) (official, state portal copy) |
| A GSTIN has 15 characters, with `Z` in 14th place and a mod-36 check digit at the end | Partly confirmed. Numbers for tax deductors and tax collectors are reported to use `D` or `C` in 14th place. **This code rejects those.** No official description of the check-digit method was found. | [TaxAdda](https://taxadda.com/gst-number-format-structure-of-gstin/) and [python-stdnum](https://sources.debian.org/data/main/p/python-stdnum/2.2-1/stdnum/in_/gstin.py) (secondary) |
| The layout of the IMS download, the GSTR-2B file and the offline-tool upload file | **Not confirmed.** GSTN's offline tool exists, but no official public description or sample of its JSON was found. The code's layouts are guesses, and the tool was not opened for this check. | [GSTN advisory on the offline tool, April 2026](https://tutorial.gst.gov.in/downloads/news/advisory_on_ims_offline_tool_23rd_april_2026.pdf) (official) |

## A claim this project does not make

Some articles said the input tax credit figures in GSTR-3B Table 4 would be locked from July 2026. No official notice of
this was found. The [GST portal help](https://tutorial.gst.gov.in/userguide/returns/GSTR3B.htm) describes those figures as
editable.
