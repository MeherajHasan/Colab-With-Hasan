import 'server-only';
import { NextResponse } from 'next/server';

export type ParsedJsonBodyResult =
  | { data: unknown; response?: undefined }
  | { data?: undefined; response: NextResponse };

function getExpectedHost(request: Request): string | null {
  const forwarded = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  if (forwarded) return forwarded.toLowerCase();

  const host = request.headers.get('host')?.trim();
  if (host) return host.toLowerCase();

  try {
    return new URL(request.url).host.toLowerCase();
  } catch {
    return null;
  }
}

export function checkSameOriginCsrf(request: Request): NextResponse | null {
  const origin = request.headers.get('origin')?.trim();
  const expectedHost = getExpectedHost(request);

  if (origin) {
    try {
      const parsedOrigin = new URL(origin);
      const validProtocol =
        parsedOrigin.protocol === 'https:' || parsedOrigin.protocol === 'http:';
      if (!validProtocol || !expectedHost || parsedOrigin.host.toLowerCase() !== expectedHost) {
        return NextResponse.json(
          { error: 'Forbidden: cross-origin request rejected.' },
          { status: 403 }
        );
      }
      return null;
    } catch {
      return NextResponse.json(
        { error: 'Forbidden: invalid request origin.' },
        { status: 403 }
      );
    }
  }

  // When Origin is absent, reject browser cross-site / same-site fetch metadata;
  // allow 'same-origin' or absent header (non-browser server/test clients).
  const fetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin') {
    return NextResponse.json(
      { error: 'Forbidden: cross-site request rejected.' },
      { status: 403 }
    );
  }

  return null;
}

/**
 * Enforces `application/json` content-type, same-origin CSRF checks, and a strict
 * streaming byte ceiling (`maxBytes`) before parsing the request body as JSON.
 */
export async function parseAiJsonBody(
  request: Request,
  maxBytes: number
): Promise<ParsedJsonBodyResult> {
  const contentType = request.headers.get('content-type')?.trim().toLowerCase() ?? '';
  if (!contentType.startsWith('application/json')) {
    return {
      response: NextResponse.json(
        { error: 'Unsupported Media Type: Content-Type must be application/json.' },
        { status: 415 }
      ),
    };
  }

  const csrfError = checkSameOriginCsrf(request);
  if (csrfError) {
    return { response: csrfError };
  }

  const contentLengthHeader = request.headers.get('content-length')?.trim();
  if (contentLengthHeader) {
    const declaredBytes = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      return {
        response: NextResponse.json(
          { error: 'Request payload is too large.' },
          { status: 413 }
        ),
      };
    }
  }

  if (!request.body) {
    return {
      response: NextResponse.json(
        { error: 'Invalid JSON request body.' },
        { status: 400 }
      ),
    };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return {
          response: NextResponse.json(
            { error: 'Request payload is too large.' },
            { status: 413 }
          ),
        };
      }
      chunks.push(value);
    }
  } catch {
    return {
      response: NextResponse.json(
        { error: 'Could not read request body.' },
        { status: 400 }
      ),
    };
  }

  if (totalBytes === 0) {
    return {
      response: NextResponse.json(
        { error: 'Invalid JSON request body.' },
        { status: 400 }
      ),
    };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const text = new TextDecoder('utf-8', { fatal: false }).decode(combined);
  try {
    const data: unknown = JSON.parse(text);
    return { data };
  } catch {
    return {
      response: NextResponse.json(
        { error: 'Invalid JSON request body.' },
        { status: 400 }
      ),
    };
  }
}

export type ParsedMultipartResult =
  | { formData: FormData; response?: undefined }
  | { formData?: undefined; response: NextResponse };

/**
 * Enforces `multipart/form-data` content-type and a strict streaming byte
 * ceiling (`maxBytes`) before parsing FormData so chunked / spoofed requests
 * cannot exhaust serverless memory.
 */
export async function parseAiMultipartFormData(
  request: Request,
  maxBytes: number
): Promise<ParsedMultipartResult> {
  const rawContentType = request.headers.get('content-type')?.trim() ?? '';
  if (!rawContentType.toLowerCase().startsWith('multipart/form-data')) {
    return {
      response: NextResponse.json(
        { error: 'Unsupported Media Type: expected multipart/form-data.' },
        { status: 415 }
      ),
    };
  }

  const contentLengthHeader = request.headers.get('content-length')?.trim();
  if (contentLengthHeader) {
    if (!/^\d+$/.test(contentLengthHeader)) {
      return {
        response: NextResponse.json(
          { error: 'Invalid Content-Length header.' },
          { status: 400 }
        ),
      };
    }
    const declaredBytes = Number.parseInt(contentLengthHeader, 10);
    if (declaredBytes > maxBytes) {
      return {
        response: NextResponse.json(
          { error: 'Audio recording is too large (max 4 MB). Try a shorter dictation.' },
          { status: 413 }
        ),
      };
    }
  }

  if (!request.body) {
    return {
      response: NextResponse.json(
        { error: 'Invalid audio upload payload.' },
        { status: 400 }
      ),
    };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return {
          response: NextResponse.json(
            { error: 'Audio recording is too large (max 4 MB). Try a shorter dictation.' },
            { status: 413 }
          ),
        };
      }
      chunks.push(value);
    }
  } catch {
    return {
      response: NextResponse.json(
        { error: 'Could not read audio upload payload.' },
        { status: 400 }
      ),
    };
  }

  if (totalBytes === 0) {
    return {
      response: NextResponse.json(
        { error: 'Invalid audio upload payload.' },
        { status: 400 }
      ),
    };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const formData = await new Response(combined, {
      headers: { 'content-type': rawContentType },
    }).formData();
    return { formData };
  } catch {
    return {
      response: NextResponse.json(
        { error: 'Invalid audio upload payload.' },
        { status: 400 }
      ),
    };
  }
}
