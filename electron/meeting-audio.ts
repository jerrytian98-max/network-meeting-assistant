import { open, stat } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import path from 'node:path'

const bytesPerSecond = 16000 * 2

export async function recordedSeconds(root: string, id: string) {
  const file = await stat(meetingAudioPath(root, id)).catch(() => null)
  return file && file.size > 44 ? (file.size - 44) / bytesPerSecond : 0
}

// Serve only a single meeting's WAV, with byte ranges for native audio seeking.
export async function playAudio(root: string, request: Request) {
  const match = /^hearcue-audio:\/\/local\/(meeting_[a-f0-9-]{36})$/.exec(request.url)
  if (!match || !['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 404 })
  const file = meetingAudioPath(root, match[1])
  const info = await stat(file).catch(() => null)
  if (!info || info.size <= 44) return new Response(null, { status: 404 })
  const size = info.size
  const range = request.headers.get('range')
  const parts = range?.match(/^bytes=(\d*)-(\d*)$/)
  const start = parts ? (parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]))) : 0
  const end = parts?.[1] && parts[2] ? Math.min(size - 1, Number(parts[2])) : size - 1
  if ((range && !parts) || start > end) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } })
  }
  const headers = new Headers({
    'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
    'Content-Length': String(end - start + 1),
  })
  if (range) headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
  const body = request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file, { start, end }), {
    strategy: { highWaterMark: 4 },
  })
  return new Response(body as ReadableStream | null, { status: range ? 206 : 200, headers })
}

export function meetingAudioPath(root: string, id: string) {
  if (!/^meeting_[a-f0-9-]{36}$/.test(id)) throw new Error('无效录音 ID')
  return path.join(root, id + '.wav')
}

function wavHeader(size: number) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(size + 36, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(16000, 24)
  header.writeUInt32LE(bytesPerSecond, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(size, 40)
  return header
}

// The meeting store serializes writes. Keep every completed chunk independently playable.
export async function appendAudio(root: string, id: string, pcm: ArrayBuffer, previousBytes: number) {
  if (!(pcm instanceof ArrayBuffer) || !pcm.byteLength || pcm.byteLength % 2 || pcm.byteLength > bytesPerSecond * 2) {
    throw new Error('录音数据格式无效')
  }
  const size = previousBytes + pcm.byteLength
  if (size > 0xffffffff - 36) throw new Error('录音已达到 WAV 文件大小上限')
  const file = await open(meetingAudioPath(root, id), previousBytes ? 'r+' : 'wx+', 0o600)
  try {
    const data = Buffer.from(pcm)
    const written = await file.write(data, 0, data.length, 44 + previousBytes)
    if (written.bytesWritten !== data.length) throw new Error('录音写入不完整，请检查磁盘空间')
    if ((await file.write(wavHeader(size), 0, 44, 0)).bytesWritten !== 44) throw new Error('无法更新录音文件头')
    return { bytes: size, seconds: size / bytesPerSecond }
  } finally {
    await file.close()
  }
}
