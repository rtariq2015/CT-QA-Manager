# Scanner folders and QA coverage

## When a drive disconnects after a restart

Choose **Settings → Connect All**. Keep CT QA Manager open. The app checks the configured folders and looks for reports as each folder opens. A folder can be accessible even if there are no new PDFs.

If the same drive keeps disconnecting, set up direct access once on the Windows PC.

1. Under the correct scanner, choose **Edit folder → Find shared path**. This works for a saved **Mapped Windows drive**. If Windows cannot identify the mapping, try again when the drive works or get the shared path from IT.
2. Confirm the server, share and scanner subfolder before choosing **Use shared path**. This changes the draft only. Leave local and USB folders as they are.
3. If Windows already has access, leave the account blank. Otherwise use the approved account for that share. Select **Remember password on this computer** only when permitted. A temporary login expires when the app closes.
4. Choose **Connect & Save**. Check that the correct scanner’s latest report appears in **Reports**. Direct access can work while File Explorer still shows a disconnected drive letter.

Temporary network outages retry after 30 seconds, then 1 minute, 2 minutes and every 5 minutes thereafter. A rejected sign-in pauses automatic attempts for that folder. Check the Windows error shown under the folder. After correcting access, choose **Retry folder and scan**. A locked account or conflicting sign-in needs IT assistance. Keep passwords out of support files and messages.

For a restart test, use an approved test share. Reboot, open the app without running a mapping script, and check the folder and newest PDF. Repeat with the network initially unavailable. Verify recovery while the app stays open, unchanged reports stay single, and a failed folder leaves other scanners usable.

## What the counts mean

**Daily coverage** shows scheduled dates with a filed Daily report. A flagged Daily report still counts as received. **Monthly** combines distinct routine test results found across that scanner’s Monthly reports through today. Reference-only runs stay visible separately. A printed exception can count as recorded. A green overall result does not establish that every expected procedure was documented.

For the example with five recorded tests, the visible summary contains light marker, sagittal/coronal light marker, topogram position, slice thickness and MTF. Calibration, homogeneity and noise are separate rows outside those five monthly checklist items. Another report documenting contrast would bring the count to six. Table positioning would bring it to seven. None of those results establishes a separate external light marker result.

For a gap, check the physical scanner and date in **Reports**, inspect **Review** for unmatched or unreadable files, and compare all applicable original summaries with the department’s QA records. Check the **Reading quality** details for unmatched rows, incomplete measurements and conflicting limits. Ask the qualified medical physicist to resolve any remaining uncertainty about applicability, missing evidence or corrective action.

## Which checks apply

Use the facility’s approved written procedure and the instructions for the installed scanner and software. These sources address different parts of that decision.

| Source | Daily | Monthly |
| --- | --- | --- |
| [New York State Department of Health CT guidance](https://www.health.ny.gov/environmental/radiological/radiation_safety_guides/docs/catguide.pdf#page=4) | On operating days, check equipment and safety before the first patient. Assess water CT number, noise, uniformity and artifacts. | Check slice thickness or sensitivity profile at each available thickness in axial and helical modes, localization lights, slice positioning, incremental table motion, CT number scale across materials and applicable hard-copy equipment. |
| [ACR CT quality control](https://accreditationsupport.acr.org/support/solutions/articles/11000056188-quality-control-ct), where applicable | Water CT number and standard deviation, plus artifact evaluation. | Visual checklist, display monitor QC and applicable dry printer QC. Follow the additional air-scan artifact check at least monthly. |
| Siemens [Definition Edge](https://content.doclib.siemens-healthineers.com/rest/v1/view?document-id=609971#page=130) and [Drive](https://content.doclib.siemens-healthineers.com/rest/v1/view?document-id=983083#page=86) instructions | Perform the daily quality checks before use as directed for the installed version. | The cited instructions include a lightmarker check in monthly constancy testing. They do not establish a universal separate external-marker row across models. |

For **New York City**, [Health Code §175.55(d)](https://www.nyc.gov/assets/doh/downloads/pdf/about/healthcode/health-code-article175.pdf#page=79) ties the testing schedule to accreditation requirements and the facility’s QA manual. A qualified medical physicist and radiologist direct the procedures, with QA committee approval. The code addresses manufacturer specifications and phantom use when accreditor daily tolerances are absent. The app’s eight items and reminder day cannot determine compliance.

[ASRT practice standards](https://www.asrt.org/docs/default-source/practice-standards/asrt-practice-standards-for-medical-imaging-and-radiation-therapy.pdf#page=27) describe the professional role in performing and evaluating QA. [Siemens Somaris 7 training](https://academy.siemens-healthineers.com/_/en-us/somaris-7-ct-system-maintenance/) covers Flash, Edge and Drive, and [Siemens X.cite training](https://academy.siemens-healthineers.com/_/en-us/ct-safety-training-hardware/) illustrates daily water and homogeneity testing. The exact X.cite configuration and local procedure still determine how to document external light marker testing. No checklist item has been automatically waived.
