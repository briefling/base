// MailIn Lambda: the Lambda action of the stack's SES receipt rule (infra/app.ts, cfg.mailIn), invoked by SES after its S3
// action stored the raw mail under `in/<messageId>`. Never from outside (no URL, no API: only SES of this account may
// invoke it). Reads the mail, hands it to hub/src/mailin.ts, deletes it (the bucket also expires it after a day).
import { S3Client, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { store, newId, makeSenderFromEndpoint, queuePush, users } from '../aws.ts';
import { receiveMail } from '../mailin.ts';
import { MAIL_RAW_MAX } from '../../../protocol/mailin.ts';
import { logError, errOf } from '../log.ts';

const sender = makeSenderFromEndpoint(process.env.WS_ENDPOINT!);
const s3 = new S3Client({});
const BUCKET = process.env.MAIL_BUCKET!, DOMAIN = process.env.MAIL_DOMAIN!;

interface SesRecord { ses?: { mail?: { messageId?: string; destination?: string[] }; receipt?: Record<string, any> & { recipients?: string[] } } }

export async function handler(e: { Records?: SesRecord[] }) {
  for (const rec of e?.Records ?? []) {
    const id = rec.ses?.mail?.messageId;
    if (!id || !/^[a-z0-9]{1,100}$/i.test(id)) { logError('mail_in_bad_event'); continue; }
    const Key = `in/${id}`;
    try {
      const o = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key }));
      const raw = (o.ContentLength ?? 0) > MAIL_RAW_MAX ? null : await o.Body!.transformToByteArray();
      const r = rec.ses!.receipt ?? {};
      await receiveMail({ store, sender, now: () => Date.now(), newId, queuePush, users }, DOMAIN,
        { messageId: id, recipients: r.recipients ?? [], verdicts: { spamVerdict: r.spamVerdict, virusVerdict: r.virusVerdict, dkimVerdict: r.dkimVerdict, dmarcVerdict: r.dmarcVerdict } }, raw);
    } catch (err) { logError('mail_in_failed', { err: errOf(err) }) }
    finally { await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key })).catch(() => {}) }
  }
}
