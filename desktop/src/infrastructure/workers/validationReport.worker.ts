import { decodeValidationReport } from './validationReportReader.js';
self.onmessage = (event: MessageEvent<ArrayBuffer>) => {
  try {
    self.postMessage({ report: decodeValidationReport(new Uint8Array(event.data)) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
