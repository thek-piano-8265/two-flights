import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs'

/**
 * The public end. A phone that has just changed a board says so: "look at ABC234".
 * It has no access to the database. All it can do is put six letters in a queue,
 * so the worst a stranger can do is make the worker look at a board where nothing is due.
 */
const sqs = new SQSClient({ ...(process.env.SQS_ENDPOINT ? { endpoint: process.env.SQS_ENDPOINT } : {}) })

export const handler = async (event: { body?: string; isBase64Encoded?: boolean }) => {
  const body = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString() : event.body ?? ''
  const code = body.trim().toUpperCase()
  if (!/^[A-HJKMNP-Z2-9]{6}$/.test(code)) return { statusCode: 400, body: '' }
  await sqs.send(new SendMessageCommand({ QueueUrl: process.env.QUEUE_URL, MessageBody: JSON.stringify({ code }) }))
  return { statusCode: 202, body: '' }
}
