import { spawn } from "node:child_process";
export const protocolVersion = 1;
export const readerVersion = "0.1.0";

export function extractProcess(binary, input, directory, runId, options = {}) {
  return new Promise((resolve, reject) => {
    options.signal?.throwIfAborted();
    const args = argumentsForReader(input, directory, runId);
    const child = spawn(binary, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let state = "starting",
      buffer = "",
      receipt,
      error,
      force,
      deadline;
    const timer = setTimeout(
      () => stop(new Error("Archive reader handshake timed out")),
      options.startTimeout ?? 15000,
    );
    const cancel = () => stop(new Error("Archive reading cancelled"));
    function control(type) {
      return JSON.stringify({ type, protocolVersion, runId }) + "\n";
    }
    function stop(reason) {
      if (error) return;
      error = reason;
      child.stdin.end(control("cancel"));
      force = setTimeout(() => child.kill("SIGKILL"), options.grace ?? 1500);
    }
    function consume(line) {
      const msg = protocolMessage(line, runId);
      if (
        state === "starting" &&
        msg.type === "ready" &&
        msg.readerVersion === readerVersion
      ) {
        clearTimeout(timer);
        state = "extracting";
        deadline = setTimeout(
          () => stop(new Error("Archive extraction timed out")),
          options.timeout ?? 1800000,
        );
        child.stdin.write(control("start"));
      } else if (state === "extracting" && msg.type === "published") {
        receipt = msg;
        state = "published";
      } else
        throw new Error("Unexpected archive protocol message: " + msg.type);
    }
    options.signal?.addEventListener("abort", cancel, { once: true });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (error) return;
      try {
        buffer += chunk;
        if (buffer.length > 65536)
          throw new Error("Oversized archive protocol message");
        let idx;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          consume(buffer.slice(0, idx));
          buffer = buffer.slice(idx + 1);
        }
      } catch (reason) {
        stop(reason);
      }
    });
    child.stderr.on("data", (chunk) => options.onLog?.(chunk.toString()));
    // Drain stdout first: EPIPE during shutdown must not replace a structured reader error.
    let pipeError;
    child.stdin.on("error", (reason) => {
      pipeError ??= reason;
    });
    child.once("error", stop);
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      clearTimeout(deadline);
      clearTimeout(force);
      options.signal?.removeEventListener("abort", cancel);
      if (error || code !== 0 || buffer.length || state !== "published") {
        reject(readerFailure(error ?? pipeError, runId, code, signal, state));
      } else resolve(receipt);
    });
  });
}

function protocolMessage(line, runId) {
  const msg = JSON.parse(line);
  if (msg.runId !== runId || msg.protocolVersion !== protocolVersion)
    throw new Error("Archive protocol identity mismatch");
  if (msg.type === "error")
    throw Object.assign(new Error(msg.message), {
      code: msg.code,
      stage: msg.stage,
      operation: msg.operation,
      pathKind: msg.pathKind,
      osCode: msg.osCode,
      entriesWritten: msg.entriesWritten,
    });
  return msg;
}

function argumentsForReader(input, directory, runId) {
  const args = [
    "extract",
    "--input",
    input,
    "--work-dir",
    directory,
    "--run-id",
    runId,
    "--protocol-version",
    "1",
  ];
  return args;
}

function readerFailure(error, runId, code, signal, state) {
  const failure =
    error ?? new Error("Archive reader failed: " + (signal ?? code));
  return Object.assign(failure, {
    runId,
    exitCode: code,
    signal,
    stage: failure.stage ?? state,
  });
}
