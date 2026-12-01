// Pilot sign-up Lambda (hub/src/pilot.ts), behind the app's CloudFront only (`/api/pilot`, Function URL with IAM auth
// signed by the distribution's OAC: no other way in). Its role may write two key families of the table, nothing else.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { handlePilot, type PilotDb } from '../pilot.ts';

const TABLE = process.env.TABLE!;
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const db: PilotDb = {
  async bump(key, max, ttl) {
    try {
      await doc.send(new UpdateCommand({ TableName: TABLE, Key: key, UpdateExpression: 'ADD n :one SET #t = :ttl',
        ConditionExpression: 'attribute_not_exists(n) OR n < :max', ExpressionAttributeNames: { '#t': 'ttl' },
        ExpressionAttributeValues: { ':one': 1, ':max': max, ':ttl': ttl } }));
      return true;
    } catch (e: any) { if (e?.name === 'ConditionalCheckFailedException') return false; throw e; }
  },
  async put(item) {
    await doc.send(new PutCommand({ TableName: TABLE, Item: item, ConditionExpression: 'attribute_not_exists(pk)' }));
  },
};

/** `CloudFront-Viewer-Address` is `<ip>:<port>` (IPv6 unbracketed): the port goes, the address stays. */
export const viewerIp = (h: string | undefined) => h ? h.slice(0, h.lastIndexOf(':')) : '';

type UrlEvent = { body?: string; isBase64Encoded?: boolean; headers?: Record<string, string>; requestContext: { http: { method: string } } };

export async function handler(e: UrlEvent) {
  const body = e.isBase64Encoded ? Buffer.from(e.body ?? '', 'base64').toString('utf8') : e.body ?? '';
  const r = await handlePilot({ method: e.requestContext.http.method, body, ip: viewerIp(e.headers?.['cloudfront-viewer-address']) }, db);
  return { statusCode: r.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(r.body) };
}
