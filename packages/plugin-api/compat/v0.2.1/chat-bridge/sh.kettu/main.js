// @ts-check
/// <reference path="../../../../index.d.ts" />

const API = 'https://api.chat.example.com'

/** @type {Map<string, string>} Each open socket's connection. */
const sockets = new Map()

kettu.on('botChannel.start', async ({ channel, connection }) => {
  if (!connection) return
  const { token } = await kettu.call('bots.credentials', { channel, connection: connection.id })
  const { id } = await kettu.call('network.ws.open', {
    url: 'wss://gateway.chat.example.com/socket',
    headers: { authorization: `Bot ${token}` },
  })
  sockets.set(id, connection.id)
})

kettu.on('network.ws.open', async ({ id }) => {
  await kettu.call('network.ws.send', { id, data: JSON.stringify({ hello: true }) })
  await kettu.call('bots.channelStatus', {
    channel: 'chat',
    connection: sockets.get(id),
    state: 'connected',
    identity: { id: 'bot-1', label: '@example' },
  })
})

kettu.on('network.ws.message', async ({ id, data }) => {
  const message = JSON.parse(data)
  const { bots } = await kettu.call('bots.list', { channel: 'chat', connection: sockets.get(id) })
  if (bots.length === 0) return
  const { file } = await kettu.call('network.download', `${API}/files/${message.file}`)
  await kettu.call('bots.inbound', {
    channel: 'chat',
    connection: sockets.get(id),
    dedupId: message.id,
    chatId: message.room,
    senderId: message.from,
    senderLabel: message.name,
    isDirect: true,
    text: message.text,
    files: file ? [{ name: 'photo.png', handle: file.handle }] : [],
  })
})

kettu.on('network.ws.error', ({ message }) => console.warn(message))
kettu.on('network.ws.close', async ({ id, reason }) => {
  const connection = sockets.get(id)
  sockets.delete(id)
  await kettu.call('bots.channelStatus', {
    channel: 'chat',
    connection,
    state: 'reconnecting',
    detail: reason,
  })
})

kettu.on('botChannel.stop', async () => {
  for (const id of sockets.keys()) await kettu.call('network.ws.close', { id, code: 1000 })
})

kettu.on('botChannel.reply', async ({ chatId, payload }) => {
  await kettu.call('network.fetch', `${API}/rooms/${chatId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ text: payload.body }),
  })
})

kettu.on('botChannel.test', async ({ channel, connection, draft }) => {
  const { token } = await kettu.call('bots.credentials', {
    channel,
    connection: connection?.id ?? '',
  })
  return token
    ? { ok: true, identity: { id: 'bot-1', label: draft ? '@draft' : '@example' } }
    : { ok: false, error: 'No token' }
})

kettu.on('channel.notice', async ({ kind, title, request }) => {
  console.log(`${kind}: ${title}`)
  if (!request) return
  await kettu.call('requests.answer', { request: request.id, decision: 'deny', from: 'ops' })
})
