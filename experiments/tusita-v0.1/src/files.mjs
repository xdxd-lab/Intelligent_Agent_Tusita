import { randomUUID } from 'node:crypto'
import { basename, dirname, resolve } from 'node:path'
import { constants, closeSync, fstatSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import { check, day } from './store.mjs'

export const fileLimit = 4 * 1024 * 1024
const quota = 256 * 1024 * 1024

function sniff(data, name) {
  if (/\.png$/i.test(name) && data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png'
  if (/\.jpe?g$/i.test(name) && data.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg'
  if (/\.webp$/i.test(name) && data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP') return 'image/webp'
  if (/\.pdf$/i.test(name) && data.subarray(0, 5).toString() === '%PDF-') return 'application/pdf'
  if (/\.(txt|md|csv|json)$/i.test(name) && !data.includes(0) && Buffer.from(data.toString()).equals(data)) return 'text/plain'
  check(false, 415, '請用 PNG、JPG、WebP、PDF 或 UTF-8 純文字檔')
}

export function createFiles({ files, one, run, all }) {
  function location(id) {
    const path = resolve(files, z.uuid().parse(id))
    check(dirname(path) === files && realpathSync(files) === files, 404, '附件路徑無效')
    return path
  }
  function save(owner, filename, data) {
    check(data.length && data.length <= fileLimit, 413, '每個附件須介於 1 byte 到 4 MiB')
    const name = basename(filename.replaceAll('\\', '/')).replace(/[\p{C}]/gu, '').slice(0, 120) || 'file'
    const mime = sniff(data, name)
    const id = randomUUID()
    const path = location(id)
    check(one('SELECT coalesce(sum(size),0) total FROM files').total + data.length <= quota,
      413, '附件總容量已達 256 MiB')
    writeFileSync(path, data, { flag: 'wx', mode: 0o600 })
    try {
      run('INSERT INTO files(id,owner,name,mime,size,created) VALUES(?,?,?,?,?,?)',
        id, owner, name, mime, data.length, Date.now())
    } catch (error) { unlinkSync(path); throw error }
    return { id, name, mime, size: data.length }
  }
  function read(actor, id) {
    const path = location(id)
    const file = one('SELECT name,mime,size FROM files WHERE id=? AND (message IS NOT NULL OR owner=?)', id, actor)
    check(file, 404, '找不到附件')
    let fd
    try {
      check(realpathSync(path) === path, 404, '附件無效')
      fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      const stat = fstatSync(fd)
      check(stat.isFile() && stat.size === file.size, 404, '附件無效')
      return { ...file, data: readFileSync(fd) }
    } catch { check(false, 404, '附件無法讀取') }
    finally { if (fd !== undefined) closeSync(fd) }
  }
  function cleanup() {
    for (const { id } of all('SELECT id FROM files WHERE message IS NULL AND created<?', Date.now() - day)) {
      try { unlinkSync(location(id)) } catch (err) { if (err.code !== 'ENOENT') continue }
      run('DELETE FROM files WHERE id=? AND message IS NULL', id)
    }
  }
  return { save, read, cleanup }
}
