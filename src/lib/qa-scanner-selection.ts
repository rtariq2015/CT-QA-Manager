import { createContext } from "react";
export const ScannerSelection = createContext<((id: string | undefined) => void) | null>(null);
