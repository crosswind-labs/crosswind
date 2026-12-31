import type { ReactNode } from "react";
import type { LocalManifest, ManagedManifest } from "@crosswindcss/protocol";

export function CrosswindStyles(props: {
  manifest: LocalManifest | ManagedManifest;
  live?: boolean;
}): Promise<ReactNode>;
