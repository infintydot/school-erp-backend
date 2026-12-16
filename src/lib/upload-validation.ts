import { BadRequestError } from './errors.js';

export const ALLOWED_DOCUMENT_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export const MAX_DOCUMENT_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

/** Resolves the real MIME type of an upload and rejects anything that is not a genuine PDF or photo. */
export function inferAndValidateDocumentType(fileName: string, rawContentType: string, bytes: Uint8Array): string {
  if (bytes.byteLength === 0) {
    throw new BadRequestError('Uploaded file is empty');
  }
  if (bytes.byteLength > MAX_DOCUMENT_SIZE_BYTES) {
    throw new BadRequestError('File size exceeds the 10 MB limit');
  }

  let mime = rawContentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime === 'image/jpg') {
    mime = 'image/jpeg';
  }
  if (!mime || mime === 'application/octet-stream') {
    const ext = fileName.split('.').pop()?.toLowerCase();
    if (ext === 'pdf') mime = 'application/pdf';
    else if (ext === 'jpg' || ext === 'jpeg') mime = 'image/jpeg';
    else if (ext === 'png') mime = 'image/png';
    else if (ext === 'webp') mime = 'image/webp';
  }

  if (!(ALLOWED_DOCUMENT_MIME_TYPES as readonly string[]).includes(mime)) {
    throw new BadRequestError('Only PDF, PNG, JPG, and WEBP files are allowed');
  }

  // Verify magic bytes match claimed MIME type so renamed executables/HTML cannot pass
  if (mime === 'application/pdf') {
    const header = Buffer.from(bytes.subarray(0, 5)).toString('ascii');
    if (header !== '%PDF-') {
      throw new BadRequestError('Invalid PDF file signature');
    }
  } else if (mime === 'image/png') {
    if (
      bytes.byteLength < 8 ||
      bytes[0] !== 0x89 ||
      bytes[1] !== 0x50 ||
      bytes[2] !== 0x4e ||
      bytes[3] !== 0x47
    ) {
      throw new BadRequestError('Invalid PNG file signature');
    }
  } else if (mime === 'image/jpeg') {
    if (bytes.byteLength < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
      throw new BadRequestError('Invalid JPEG file signature');
    }
  } else if (mime === 'image/webp') {
    const riff = Buffer.from(bytes.subarray(0, 4)).toString('ascii');
    const webp = Buffer.from(bytes.subarray(8, 12)).toString('ascii');
    if (bytes.byteLength < 12 || riff !== 'RIFF' || webp !== 'WEBP') {
      throw new BadRequestError('Invalid WEBP file signature');
    }
  }

  return mime;
}
