// Export Lambda (hub/src/export.ts): one space's zip per invocation, invoked asynchronously by the Message Lambda
// (`export.start`), 15 min at most. Reads the table and the attachments, writes `z/<space>/<id>.zip`, tells the lead.
import { store, newId, makeSenderFromEndpoint, files } from '../aws.ts';
import { runExport, type ExportJob } from '../export.ts';

const sender = makeSenderFromEndpoint(process.env.WS_ENDPOINT!);

export async function handler(job: ExportJob) {
  const r = await runExport({ store, sender, now: () => Date.now(), newId, files }, job);
  console.log('export_run', JSON.stringify(r)); // counts and duration only, never content
}
