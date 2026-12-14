'use strict';
/**
 * Minimal multipart/form-data parser for a single file upload.
 *
 * Deliberately dependency-free (the MVP must run with a bare Node.js).
 * It understands exactly what a browser <form> / FormData sends: one or more
 * parts separated by the boundary from the Content-Type header. The boundary
 * is generated per-request by the browser and cannot practically appear in
 * the audio payload.
 */

function parseContentDisposition(headerBlock) {
  const match = /content-disposition:\s*form-data;([^\r\n]*)/i.exec(headerBlock);
  if (!match) return {};
  const params = match[1];
  const name = /name="([^"]*)"/.exec(params);
  const filename = /filename="([^"]*)"/.exec(params);
  const type = /content-type:\s*([^\r\n]+)/i.exec(headerBlock);
  return {
    name: name ? name[1] : null,
    filename: filename ? filename[1] : null,
    contentType: type ? type[1].trim() : null,
  };
}

/**
 * @param {Buffer} body raw request body
 * @param {string} contentType request Content-Type header
 * @returns {{filename: string, contentType: string|null, data: Buffer} | null}
 *   The part named "audio" if present, otherwise the first file part.
 */
function parseSingleFile(body, contentType) {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType || '');
  if (!boundaryMatch) return null;
  const boundary = Buffer.from(`--${(boundaryMatch[1] || boundaryMatch[2]).trim()}`);
  const headerSeparator = Buffer.from('\r\n\r\n');

  const parts = [];
  let searchFrom = 0;
  for (;;) {
    const boundaryIdx = body.indexOf(boundary, searchFrom);
    if (boundaryIdx === -1) break;
    const partStart = boundaryIdx + boundary.length;
    // "--boundary--" is the closing delimiter.
    if (body[partStart] === 0x2d && body[partStart + 1] === 0x2d) break;
    const headerEnd = body.indexOf(headerSeparator, partStart);
    if (headerEnd === -1) break;
    const headers = body.slice(partStart, headerEnd).toString('utf8');
    const dataStart = headerEnd + headerSeparator.length;
    const nextBoundaryIdx = body.indexOf(boundary, dataStart);
    if (nextBoundaryIdx === -1) break;
    // The CRLF immediately before the next boundary is part of the delimiter.
    let dataEnd = nextBoundaryIdx;
    if (body[dataEnd - 2] === 0x0d && body[dataEnd - 1] === 0x0a) dataEnd -= 2;
    const meta = parseContentDisposition(headers);
    parts.push({ ...meta, data: body.slice(dataStart, dataEnd) });
    searchFrom = nextBoundaryIdx + boundary.length;
  }

  const fileParts = parts.filter((p) => p.filename != null);
  return (
    fileParts.find((p) => p.name === 'audio') || fileParts[0] || null
  );
}

module.exports = { parseSingleFile };
