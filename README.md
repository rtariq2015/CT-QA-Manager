# CT QA Manager

**A Windows program that keeps track of Siemens CT quality assurance reports.** It reads the QA PDFs your scanners produce, shows which Daily and Monthly checks are in, and files a copy of each report in a library on your own computer. It works without the internet.

[**Download for Windows**](https://github.com/rtariq2015/CT-QA-Manager/releases/latest/download/CT-QA-Manager-Windows-x64.zip) · [**Update an existing copy**](https://github.com/rtariq2015/CT-QA-Manager/releases/latest/download/CT-QA-Manager-Update-x64.zip) · [What's new](https://github.com/rtariq2015/CT-QA-Manager/releases/latest)

![Today page with four example scanners](docs/images/today.png)

*All pictures use made-up reports.*

## Start

1. Download the Windows ZIP and extract the whole folder to a place you can save files to.
2. Open **CT QA Manager.exe**.
3. In **Settings**, choose **Add scanner**, pick the model and the folder that holds its PDFs, then choose **Save & connect**.

To read PDFs once without adding a scanner, use **Folders → Import from folder**.

## Update

**Do not delete your program folder.** Your reports, filing decisions and settings are inside it, in **QA Library**, **QA State** and **Settings.json**.

1. Close CT QA Manager and back up the whole program folder.
2. Extract the Update ZIP and run **Apply-Update.cmd**.
3. Paste the path of the folder that contains **CT QA Manager.exe**.

The update keeps the earlier app files as a backup. If it says the Electron version is different, use the full Windows ZIP instead: extract it to a new folder, then copy **QA Library**, **QA State** and **Settings.json** into it before you open it. If your earlier folder has no **QA State**, keep using that folder and update it.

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
- **Settings → Backup & help** saves your settings and filing decisions. That file does not contain PDFs or passwords.
- The optional Google Drive backup (beta) copies your library, including its PDFs, to a folder you choose. Use it only with an account approved for these reports.

## Move to another PC

1. Open the program once on the old PC, then close it normally.
2. Copy the entire program folder to the new PC. Do not copy it while the program is open.
3. Open it on the new PC. Enter network passwords again, and reselect any folder that has moved.

Copying **Settings.json** alone moves the settings, not the saved reports or filing decisions.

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
