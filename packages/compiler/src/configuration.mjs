export function configurationError(code, detail) {
  return Object.assign(new Error(detail), { code, detail });
}

export function assertSeparator(separator) {
  if (separator !== undefined && separator !== ":")
    throw configurationError(
      "UNSUPPORTED_TAILWIND_SEPARATOR",
      `Tailpack cannot select utilities with separator ${JSON.stringify(separator)}. Use ":" and write variants like hover:bg-rose-300.`,
    );
}
