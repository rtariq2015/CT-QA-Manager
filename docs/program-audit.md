# CT QA Manager reliability audit

Reviewed against the 6.9.2 test build. These changes are local to the working branch. The Windows restart procedure below remains open.

## Findings by screen

| Area | What changed | How to check |
| --- | --- | --- |
| Settings and Connect All | The portable settings file omits usernames. A scan could lose the account that Settings had restored on this PC. The Windows app now uses the account for the saved share and checks signed-in sessions before looking for shared folder aliases. | Restart without a mapping script. A successful scan must open the correct folder and find a new test PDF. A folder badge alone is insufficient. |
| Folders | A manual retry keeps priority if a scheduled scan is running. A mapped drive can propose a direct network path for confirmation. | Schedule a check, retry a folder during that check and verify the retry in Log. Local and USB paths must stay unchanged. |
| Today and Monthly | Reference runs remain visible in history. The coverage shown through today excludes future dates. | Compare the checklist with the dated summaries. A reference-only month receives no routine credit, even if manually filed as Monthly. |
| Review and Reports | Printed section exceptions take priority over a conflicting overall result. New comparisons check paired columns, identity of the acquisition and printed limits. | A missing column must remain partial. A conflicting printed result or out-of-range measurement must remain visible after filing and rereading. |
| PDF viewer | The X.cite reader recognizes per-slice limits and baselines, split headings, continued homogeneity tables, split contrast tolerances and wrapped reference labels. Reader upgrades check an existing PDF digest before merging evidence. | Compare page, value, baseline, bounds, tube, slice and mode with the PDF. Check that a replacement PDF with a different digest is rejected. |
| Trends | Today and Trends now use the same comparison rules. A directional watch needs four eligible, comparable Daily samples with distinct times. | Check changes in acquisition settings and repeated timestamps. A watch is a prompt to review readings. |
| Exports and backups | Folder copies use the selected scope and current assignment. The app checks the bytes when the destination supports readback and writes the inventory last. A duplicate JSON key invalidates the backup before restore. | Compare the selected IDs with the inventory. If a write fails, inspect the partially written destination before retrying. |
| Log and Help | Folder failure details and instructions distinguish temporary availability problems from a rejected sign-in. Existing refresh choices are preserved. | See the [folder recovery and QA guide](qa-review.md) for the steps and source documents. |

## Local checks

- TypeScript, JavaScript syntax and the automated application, SQLite and storage tests passed. ESLint reported six React Fast Refresh warnings with the formatting rule disabled.
- The desktop renderer built successfully. All nine screens opened with synthetic settings at 900 × 600, 1280 × 800 and 1920 × 1080. The check measured horizontal overflow and browser errors. It did not exercise Windows shell integration.
- The C# helper compiled and passed tests with simulated drives. The cases cover changed destinations, busy drives, rejected logins and active sessions.
- For a synthetic library of 2,500 reports with 20 readings each, the median time to compute trend warnings fell from about 44 ms to 25 ms over 11 timed iterations per implementation. The results matched on every iteration. This measures one calculation on the development machine.

## Windows acceptance still needed

Use a test account and approved test shares. Start with a known folder and one synthetic QA document per scanner.

1. Connect and save. Exit the app and reboot. Leave any drive mapping script closed. Open the app and confirm the saved identity opens the intended share. A direct share can work even when Explorer still shows a disconnected drive.
2. Start with the network unavailable. Restore it while the app stays open. Confirm the next retry finds the test document once. A failed folder must leave the others usable.
3. With scheduled checks enabled, add a second synthetic PDF and confirm that it appears after the next completed scan. Repeat after a manual retry during an active scan.
4. Confirm with IT that a rejected login pauses retries and that correcting the saved account restores access. Confirm that active connections, unrelated shares, USB folders and open files are undisturbed.

A coverage count describes the reports the app found. Review missing or uncertain evidence against the facility’s written QA procedure before sign-off.
