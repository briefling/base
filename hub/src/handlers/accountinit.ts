// Account initialisation Lambda (hub/src/accountinit.ts), behind the app's CloudFront only (`/api/accounts`, Function URL
// with IAM auth signed by the distribution's OAC: no other way in). Its role reads the service token, finds and invites
// accounts of this pool, and writes the rate counter and the account profiles, nothing else.
import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { store, users, KEY_CACHE_MS } from '../aws.ts';
import { setValidated } from '../accounts.ts';
import { handleAccountInit, TOKEN_HEADER, type AccountInitDeps } from '../accountinit.ts';

const TABLE = process.env.TABLE!;
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const ssm = new SSMClient({});

/** Only a found token is cached, for KEY_CACHE_MS: a rotation (scripts/put-account-token.ts) lands within 10 min. */
let cached: { value: string; at: number } | null = null;
async function token(): Promise<string | null> {
  if (cached && Date.now() - cached.at < KEY_CACHE_MS) return cached.value;
  cached = null;
  try {
    const v = (await ssm.send(new GetParameterCommand({ Name: process.env.TOKEN_PARAM!, WithDecryption: true }))).Parameter?.Value;
    if (v) cached = { value: v, at: Date.now() };
  } catch (e: any) { if (e?.name !== 'ParameterNotFound') throw e }
  return cached?.value ?? null;
}

const deps: AccountInitDeps = {
  token,
  async bump(key, max, ttl) {
    try {
      await doc.send(new UpdateCommand({ TableName: TABLE, Key: key, UpdateExpression: 'ADD n :one SET #t = :ttl',
        ConditionExpression: 'attribute_not_exists(n) OR n < :max', ExpressionAttributeNames: { '#t': 'ttl' },
        ExpressionAttributeValues: { ':one': 1, ':max': max, ':ttl': ttl } }));
      return true;
    } catch (e: any) { if (e?.name === 'ConditionalCheckFailedException') return false; throw e; }
  },
  users: users!,
  validate: account => setValidated({ store }, account, true),
};

type UrlEvent = { body?: string; isBase64Encoded?: boolean; headers?: Record<string, string>; requestContext: { http: { method: string } } };

export async function handler(e: UrlEvent) {
  const body = e.isBase64Encoded ? Buffer.from(e.body ?? '', 'base64').toString('utf8') : e.body ?? '';
  const r = await handleAccountInit({ method: e.requestContext.http.method, body, token: e.headers?.[TOKEN_HEADER] }, deps);
  return { statusCode: r.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(r.body) };
}
