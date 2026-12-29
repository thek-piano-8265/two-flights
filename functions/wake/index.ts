import { createClient } from '@aws-amplifygen3/backend-client-js'
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs'
import { fromNodeProviderChain } from '@aws-sdk/credential-providers'
import { sendNotification } from 'web-push'
import { look, type Outside } from './relay'

const { AMPLIFY_BACKEND_URL, QUEUE_URL, SQS_ENDPOINT, VAPID_PUBLIC, VAPID_PRIVATE, APP_ORIGIN } = process.env
const sqs = new SQSClient({ ...(SQS_ENDPOINT ? { endpoint: SQS_ENDPOINT } : {}) })
const backend = createClient(AMPLIFY_BACKEND_URL!, { awsCredentialsProvider: fromNodeProviderChain() })

export const outside: Outside = {
  rpc: async (fn, args) => {
    const { data, error } = await backend.rpc(fn, args)
    if (error) throw new Error(`${fn}: ${error.code} ${error.message}`)
    return data as never
  },
  push: async (to, payload, urgent) => {
    try {
      const r = await sendNotification(to, payload, {
        vapidDetails: { subject: APP_ORIGIN!, publicKey: VAPID_PUBLIC!, privateKey: VAPID_PRIVATE! },
        TTL: 600, urgency: urgent ? 'high' : 'normal', timeout: 8000,
      })
      return r.statusCode
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode
      if (!status) throw e
      return status
    }
  },
  later: async (code, seconds) => {
    await sqs.send(new SendMessageCommand({ QueueUrl: QUEUE_URL, MessageBody: JSON.stringify({ code }), DelaySeconds: seconds }))
  },
}

type Event = { Records?: { messageId: string; body: string }[] }

/** Two callers: the queue, with boards to look at, and EventBridge Scheduler once a day, with nothing. */
export const handler = async (event: Event) => {
  if (!event.Records) return { swept: await outside.rpc<number>('sweep', {}) }
  const failed: { itemIdentifier: string }[] = [], seen = new Set<string>()
  for (const r of event.Records) {
    const { code } = JSON.parse(r.body) as { code: string }
    if (seen.has(code)) continue
    seen.add(code)
    try { console.log(JSON.stringify({ code, ...(await look(code, outside)) })) }
    catch (e) { console.error(String(e)); failed.push({ itemIdentifier: r.messageId }) }
  }
  return { batchItemFailures: failed }                        // SQS brings these back
}
