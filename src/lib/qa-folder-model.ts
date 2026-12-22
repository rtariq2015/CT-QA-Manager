import type { ScannerId } from "./qa-data";
import type { DesktopBridge } from "./qa-desktop";

/** One model must be supported by every selected PDF. Never infer it from the path. */
export async function previewFolderModel(
  next: NonNullable<DesktopBridge["nextPreview"]>,
  id: string,
  signal: AbortSignal,
  progress: (text: string) => void,
) {
  let model: ScannerId | undefined;
  let count = 0;
  try {
    const { detectSetupModel } = await import("./qa-pdf");
    for (;;) {
      signal.throwIfAborted();
      const batch = await next(id);
      signal.throwIfAborted();
      if (!batch.total) return { error: "No PDFs were found in this folder." };
      if (!batch.files.length) throw Error();
      for (const data of batch.files) {
        signal.throwIfAborted();
        progress(`Checking scanner model in PDF ${++count} of ${batch.total}…`);
        const printed = await detectSetupModel(data);
        signal.throwIfAborted();
        if (model && model !== printed)
          return {
            error: "The folder contains different scanner models. Choose a folder for one scanner.",
          };
        model = printed;
      }
      if (batch.done) {
        if (!model || count !== batch.total) throw Error();
        return { model };
      }
    }
  } catch {
    return {
      error: signal.aborted
        ? "Model check stopped."
        : "Could not verify a single printed model across all PDFs. Check folder access and the reports.",
    };
  }
}
