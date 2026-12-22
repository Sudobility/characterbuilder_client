import { describe, it, expect } from 'vitest';
import { successResponse, errorResponse } from '@sudobility/types';
import { CharacterBuilderClient } from './characterbuilder-client';
import type { NetworkClient, NetworkResponse } from './network-client';
import { isInsufficientCredits } from '../errors';

function jsonResponse(status: number, body: unknown): NetworkResponse {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body: new TextEncoder().encode(JSON.stringify(body)),
  };
}

function fakeClient(
  handler: (method: string, url: string, body?: string) => NetworkResponse
): { client: CharacterBuilderClient; calls: string[] } {
  const calls: string[] = [];
  const network: NetworkClient = {
    async request(req) {
      calls.push(`${req.method} ${req.url}`);
      return handler(
        req.method,
        req.url,
        typeof req.body === 'string' ? req.body : undefined
      );
    },
  };
  const client = new CharacterBuilderClient({
    network,
    baseUrl: 'http://api.test',
    getToken: async () => 'tok',
    clientTag: 'web/test',
  });
  return { client, calls };
}

describe('CharacterBuilderClient', () => {
  it('sends the selected hairstyle tile separately from the original photo', async () => {
    const tileUrl = 'https://example.test/hairstyles/center-part-female.webp';
    const referenceImage = 'data:image/jpeg;base64,cGhvdG8=';
    const network: NetworkClient = {
      async request(request) {
        if (request.url === tileUrl) {
          expect(request.headers?.Authorization).toBeUndefined();
          return {
            status: 200,
            headers: { 'content-type': 'image/webp' },
            body: new Uint8Array([1, 2, 3, 4]),
          };
        }
        expect(JSON.parse(request.body as string)).toMatchObject({
          params: { requestedHairstyle: 'center-part' },
          referenceImage,
          hairstyleReference: 'data:image/webp;base64,AQIDBA==',
        });
        expect(request.body).not.toContain(tileUrl);
        return jsonResponse(200, successResponse({ id: 'generation' }));
      },
    };
    const client = new CharacterBuilderClient({
      network,
      baseUrl: 'http://api.test',
      getToken: async () => 'tok',
    });
    await expect(
      client.generate({
        referenceImage,
        params: { requestedHairstyle: 'center-part' },
        hairstylePreviewUrl: tileUrl,
      })
    ).resolves.toMatchObject({ id: 'generation' });
  });

  it('unwraps a success envelope', async () => {
    const { client, calls } = fakeClient(() =>
      jsonResponse(200, successResponse({ userId: 'u1', credits: 5 }))
    );
    const me = await client.me();
    expect(me.credits).toBe(5);
    expect(calls[0]).toBe('GET http://api.test/api/v1/me');
  });

  it('builds query strings for lists', async () => {
    const { client, calls } = fakeClient(() =>
      jsonResponse(200, {
        success: true,
        data: [],
        timestamp: new Date().toISOString(),
        pagination: { hasNextPage: false, nextCursor: null, pageSize: 10 },
      })
    );
    const page = await client.listCharacters({ limit: 10 });
    expect(calls[0]).toContain('/api/v1/characters?limit=10');
    expect(page.data).toEqual([]);
    expect(page.pagination.nextCursor).toBeNull();
  });

  it('sends an approved 3D head first and the uploaded likeness second', async () => {
    const head = 'data:image/jpeg;base64,aGVhZA==';
    const likeness = 'data:image/jpeg;base64,cGhvdG8=';
    const { client } = fakeClient((_method, _url, body) => {
      expect(JSON.parse(body!)).toEqual({
        kind: 'human',
        spec: { hairStyle: 'fulani-braids' },
        params: { lookalikeLevel: 'medium', headModel: true },
        referenceImage: head,
        referenceImages: [likeness],
      });
      return jsonResponse(200, successResponse({ id: 'job-1' }));
    });
    await client.generate({
      kind: 'human',
      spec: { hairStyle: 'fulani-braids' },
      params: { lookalikeLevel: 'medium' },
      referenceImage: likeness,
      approvedHead: head,
    });
  });

  it('maps a 402 to a typed insufficient-credits error', async () => {
    // The canonical envelope carries no error code or details, so the client
    // keys the typed error off the HTTP status alone.
    const { client } = fakeClient(() =>
      jsonResponse(402, errorResponse('nope'))
    );
    await expect(client.generate({ spec: {} })).rejects.toSatisfy(
      (e: unknown) => isInsufficientCredits(e)
    );
  });

  it('retries once on 401 then succeeds', async () => {
    let n = 0;
    const { client, calls } = fakeClient(() => {
      n += 1;
      return n === 1
        ? jsonResponse(401, errorResponse('expired'))
        : jsonResponse(200, successResponse({ prompt: 'hi' }));
    });
    const r = await client.compose({ spec: {} });
    expect(r.prompt).toBe('hi');
    expect(calls.length).toBe(2);
  });
});
