function clock() {
  return new Date().toISOString().slice(11, 19);
}

export function createLogger(scope) {
  const line = (level, message, error) => {
    const detail = error ? ` — ${error?.message ?? String(error)}` : "";
    const out = `${clock()} ${level.padEnd(5)} ${scope}: ${message}${detail}`;
    if (level === "info") console.log(out);
    else console.warn(out);
  };

  return {
    info: (message) => line("info", message),
    warn: (message, error) => line("warn", message, error),
    error: (message, error) => line("error", message, error),
  };
}
