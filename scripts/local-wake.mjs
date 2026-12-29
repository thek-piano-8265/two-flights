// The two functions and their queue, on your own computer. Same handlers, same SQS client;
// ElasticMQ stands in for SQS and this file stands in for Lambda's event source and Function URL.
//   docker run -d --rm --name tf-queue -p 127.0.0.1:18124:9324 softwaremill/elasticmq-native
//   npm run local:wake
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { generateVAPIDKeys } from 'web-push'
import { CreateQueueCommand, DeleteMessageCommand, ReceiveMessageCommand, SQSClient } from '@aws-sdk/client-sqs'

const PORT = 18120, SQS = process.env.SQS_ENDPOINT ?? 'http://localhost:18124'
if (!existsSync('.env.local')) {
  const k = generateVAPIDKeys()
  writeFileSync('.env.local', `VITE_BELL_URL=http://localhost:${PORT}\nVITE_VAPID_PUBLIC=${k.publicKey}\nVAPID_PRIVATE=${k.privateKey}\n`)
  console.log('Wrote .env.local. Restart the dev server so the app sees it.')
}
const env = Object.fromEntries(readFileSync('.env.local', 'utf8').split('\n').filter(Boolean).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]))
Object.assign(process.env, {
  AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'local', AWS_SECRET_ACCESS_KEY: 'local', SQS_ENDPOINT: SQS,
  AMPLIFY_BACKEND_URL: process.env.AMPLIFY_BACKEND_URL ?? JSON.parse(readFileSync('amplify.local.json', 'utf8')).local.endpoint,
  APP_ORIGIN: 'https://two-flights.example', VAPID_PUBLIC: env.VITE_VAPID_PUBLIC, VAPID_PRIVATE: env.VAPID_PRIVATE,
})
const sqs = new SQSClient({ endpoint: SQS })
const { QueueUrl } = await sqs.send(new CreateQueueCommand({ QueueName: 'two-flights', Attributes: { VisibilityTimeout: '30' } }))
process.env.QUEUE_URL = QueueUrl
const require = createRequire(import.meta.url)
const bell = require('../functions/dist/bell/index.cjs').handler, wake = require('../functions/dist/wake/index.cjs').handler

createServer(async (req, res) => {
  res.setHeader('access-control-allow-origin', '*')
  let body = ''
  for await (const c of req) body += c
  const r = req.method === 'POST' ? await bell({ body }).catch(e => (console.error(String(e)), { statusCode: 500 })) : { statusCode: 405 }
  res.writeHead(r.statusCode).end()
}).listen(PORT, '127.0.0.1', () => console.log(`bell on http://localhost:${PORT}, queue on ${SQS}`))

for (;;) {
  const { Messages = [] } = await sqs.send(new ReceiveMessageCommand({ QueueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 20 })).catch(async e => (console.error(String(e)), await new Promise(f => setTimeout(f, 1000)), {}))
  if (!Messages.length) continue
  const { batchItemFailures } = await wake({ Records: Messages.map(m => ({ messageId: m.MessageId, body: m.Body })) })
  const failed = new Set(batchItemFailures.map(f => f.itemIdentifier))
  for (const m of Messages) if (!failed.has(m.MessageId)) await sqs.send(new DeleteMessageCommand({ QueueUrl, ReceiptHandle: m.ReceiptHandle }))
}
