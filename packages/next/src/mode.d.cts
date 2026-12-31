declare function crosswindMode(
  environment?: Record<string, string | undefined>,
  project?: string,
): "off" | "source" | "catalog";

export = crosswindMode;
