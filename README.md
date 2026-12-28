# CT QA Manager

**A Windows program that keeps track of Siemens CT quality assurance reports.** It reads the QA PDFs your scanners produce, shows which Daily and Monthly checks are in, and files a copy of each report in a library on your own computer. It works without the internet.

[**Latest official Windows release**](https://github.com/rtariq2015/CT-QA-Manager/releases/latest) · [**6.9.3 Windows release**](https://github.com/rtariq2015/CT-QA-Manager/releases/tag/v6.9.3)

![Today page with four example scanners](docs/images/today.png)

*All pictures use made-up reports.*

## Testing version 6.9.3

Download the single Windows ZIP and extract it to a new folder. It includes the full application, offline updater and setup guide. Use a separate test copy of your library. Keep the original folder backed up and closed during testing.

- Check startup without running a mapping script first. See the [folder setup and QA guide](docs/qa-review.md).
- Review the [audit and test plan](docs/program-audit.md) for the Siemens reader, trends and export checks.

## Earlier changes in 6.0.8

- **Scanner tabs** use the same model colors as Today. Check the name to distinguish scanners of the same model.
- **Log** shows dates, areas and counts. Search for a message, area or level. Choose **Download filtered log** to save just the matching entries. Detailed logs may contain file and folder names.
- **Exports** lets you select this month or the previous month, check counts and preview up to 20 reports. A ZIP request shows how many PDFs were included and omitted. Check the downloaded inventory for details.
- **Trends** identifies the reading and printed limits separately. Choose **Outside limits only** to narrow the table while keeping all chart points in view. Open a row to check its source.

## Start

1. Download the Windows ZIP and extract the whole folder to a place you can save files to.
2. Open **CT QA Manager.exe**.
3. In **Settings**, choose **Add scanner**, pick the model and the folder that holds its PDFs, then choose **Connect & Save**.

To read PDFs once without adding a scanner, use **Folders → Import from folder**.

## Follow a USB drive when its letter changes

Run the app from the USB drive. In **Settings**, edit the existing scanner, select **Local / Desktop**, choose its actual PDF input folder on the same drive, then **Connect & Save**. Check for **Follows program drive**. Previously saved Desktop paths need this step once. Keep scanner input folders separate from QA Library and QA State.

Close the program before ejecting the drive. On the next launch, the app checks the drive and folder identifiers at the same relative path before changing the letter. It does not search other drives or rewrite network and mapped-drive settings. If the folder cannot be verified, choose it again manually. Copying to another device, replacing a folder or changing its name can require a new selection.

Keep a separate backup before upgrading. Older builds may reject settings saved with portable folder identities.

## Refresh reports on Windows

In **Settings → General → Check folders**, choose an interval and save. New installations default to 5 minutes. Existing installations retain their choice. **On launch only** turns off periodic refresh. Temporary network failures have a separate recovery timer.

If a drive keeps disconnecting after Windows restarts, see [reconnecting scanner folders and checking QA coverage](docs/qa-review.md). The direct network option can use a shared folder without relying on a mapped drive letter.

Keep one copy open. Windows watches enabled local scanner folders and their subfolders for changes. After a short pause it queues a scan of the affected folder. All enabled folders, including network shares, are still checked at the selected interval. For a manual check use **Folders → Refresh now**. Let an active scan finish and check **Log** for the result.

In **Reports → Calendar**, select the physical scanner and the month printed on the report. A filled dot marks Monthly reports and a hollow dot marks Other reports. Neither counts as a Daily result.

## Update an existing 6.x Windows or USB installation

1. Finish any scan and close CT QA Manager. Keep a separate backup of your library.
2. Extract the release ZIP outside your program folder and open **CT QA Manager Update**.
3. Run **Apply-Update.cmd**, select the existing **CT QA Manager.exe** and confirm the version and location. Keep the drive connected until it finishes.
4. Open the same shortcut and check the version in the sidebar. Confirm your scanners and saved reports.

The offline updater checks the installed runtime, stages verified code, and keeps the old launcher and app in a **Program backup** folder. This is a program backup only. QA State, QA Library, settings and Windows logins stay in place. If interrupted, keep the entire folder and backup intact for recovery. For a fresh installation use the **CT QA Manager-win32-x64** folder in the same ZIP.

## Upgrade from 5.9.15 to 6.0

Keep the old program intact. Version 6 stores the catalog, settings and filing history in SQLite. Use the full Windows ZIP in a new folder. Do not apply an in-place update.

1. Close 5.9.15 and back up its entire program folder. Keep the original and backup separate.
2. Open a fresh 6.0 copy. In **Settings → Backup & recovery**, choose **Migrate or restore a copy**. Select the closed 5.9.15 program folder, then a separate, private output location with space for two copies.
3. After verification, close 6.0. Extract the ZIP again into a different, unopened folder. Copy **QA Library** and **QA State** together from the converted copy into that folder beside **CT QA Manager.exe**. Never combine libraries or replace an existing one.
4. Open the converted copy. Check scanner assignments, report counts, printed exceptions, filing history and a saved PDF. Check the network account for each share. Close and reopen to confirm. Keep using only one copy for new work.
5. If verification fails, keep both copies, close 6.0 and use the untouched 5.9.15 folder. Later changes in 6.0 do not transfer back.

## What each page does

| Page | What you can do |
| --- | --- |
| **Today** | See each scanner's Daily report, its printed result and its Monthly progress. |
| **Review** | Check QA exceptions, decide how unclear reports are filed, and open import issues. |
| **Reports** | Find a report by calendar, list or search, and open its PDF. |
| **Monthly** | See the latest result for each Monthly test and open its history. |
| **Trends** | Chart a reading over time against its printed limits. |
| **Folders** | Browse the saved library or import from a folder. |
| **Exports** | Save PDFs as a ZIP with a CSV and an HTML summary. |
| **Settings** | Add scanners, check their folders, set the QA schedule and make a backup. |

![Monthly checklist with example results](docs/images/monthly-results.png)

## Supported reports

Siemens SOMATOM Drive, Definition Edge and Definition Flash (syngo VB), and SOMATOM X.cite (syngo VA40A).

- The program shows the results and limits printed in the PDF. It does not make up missing limits.
- A printed NOT OK, an aborted test, a reading outside its limit or an incomplete read stays in **Review** until you check it.
- Daily, Monthly or Other is decided from the words printed in the PDF, not the file name.
- Filing a report is not a clinical sign-off.

## Your data

- PDFs are read on your computer and are not uploaded. Original scanner files are never changed.
- Saved copies go into **QA Library**, next to the program. **Open saved PDFs** opens it.
- Windows encrypts saved network passwords, and they stay on that PC and Windows account.
- **Settings → Backup & recovery** offers a full library backup including saved PDFs. The separate settings and filing export excludes PDFs and passwords.
- The optional Google Drive backup (beta) copies your library, including its PDFs, to a folder you choose. Use it only with an account approved for these reports.

## Move to another PC

1. Open the program once on the old PC, then close it normally.
2. Copy the entire program folder to the new PC. Do not copy it while the program is open.
3. Open it on the new PC. Enter network passwords again, and reselect any folder that has moved.

Keep **QA State** and **QA Library** together. A settings export alone cannot restore the library.

## If something goes wrong

- **A report is in the wrong folder:** each folder belongs to one scanner. A report from another scanner model is listed in **Review → Import issues** and is not read. Move the PDF, or correct the folder in Settings.
- **A PDF was not accepted:** open **Review → Import issues** to see the reason. Windows keeps a copy of PDFs it could not read in **QA Library → Review Inbox**.
- **Older reports show as Legacy / unassigned:** reports saved by version 5.8 have no scanner on record. Check the serial number printed in the PDF before you assign the report to a scanner.
- **A folder does not connect:** use **Test connection** for that scanner in Settings.
- **You need to share details:** use **Log → Download diagnostic file**. It leaves out file names, folder paths and PDF contents.

The [release notes](https://github.com/rtariq2015/CT-QA-Manager/releases/latest) list known issues.

## For developers

```sh
npm install
npm test
npm run dev
npm run package:windows
```

The package command creates `electron-release/CT QA Manager-win32-x64`.
