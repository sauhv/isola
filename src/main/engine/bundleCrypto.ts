import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto'
import { IsolaError } from '../errors'

export const BUNDLE_PASSWORD_MIN = 8

/** Vỏ file .isola có mật khẩu. Tham số scrypt cố định theo `version`, không đọc từ file. */
export interface EncryptedBundle {
  isola: 'profiles-encrypted'
  version: 1
  /** Các trường dưới đều là base64. */
  salt: string
  iv: string
  tag: string
  data: string
}

// Gắn định danh + version vào phần xác thực để không tráo được vỏ file.
const AAD = Buffer.from('isola:profiles-encrypted:1')

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  // Chuẩn hóa Unicode: cùng mật khẩu có dấu nhưng bộ gõ khác (dựng sẵn/tổ hợp) vẫn ra một khóa.
  return new Promise((resolve, reject) =>
    scrypt(password.normalize('NFC'), salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key)
    )
  )
}

export async function encryptBundle(plain: string, password: string): Promise<EncryptedBundle> {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', await deriveKey(password, salt), iv)
  cipher.setAAD(AAD)
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return {
    isola: 'profiles-encrypted',
    version: 1,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64')
  }
}

/** Giải mã. Sai mật khẩu và file bị sửa cho cùng một lỗi (GCM không phân biệt được). */
export async function decryptBundle(file: EncryptedBundle, password: string): Promise<string> {
  const salt = Buffer.from(file.salt, 'base64')
  const iv = Buffer.from(file.iv, 'base64')
  const tag = Buffer.from(file.tag, 'base64')
  if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16) throw new IsolaError('BUNDLE_INVALID')
  const key = await deriveKey(password, salt)
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
    decipher.setAAD(AAD)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(Buffer.from(file.data, 'base64')), decipher.final()]).toString('utf8')
  } catch {
    throw new IsolaError('BUNDLE_PASSWORD')
  }
}
