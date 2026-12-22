import {
  ROUTES,
  type Character,
  type ComposeRequestInput,
  type ComposeResponse,
  type ConsumableBalanceResponse,
  type CreateCharacterRequest,
  type CreditProduct,
  type AnalyzeRequest,
  type AnalyzeResponse,
  type DescribeRequest,
  type DescribeResponse,
  type DistributionRequest,
  type DistributionResponse,
  type Generation,
  type GeneratedImage,
  type GenerateRequestInput,
  type VisualStyleGroup,
  type MeResponse,
  type SheetRequestInput,
  type UpdateCharacterRequest,
} from '@sudobility/characterbuilder_types';
import { type PaginatedResponse } from '@sudobility/types';
import { ApiError, apiErrorFrom } from '../errors';
import {
  type HttpMethod,
  type NetworkClient,
  type NetworkResponse,
} from './network-client';

const API_BASE_PATH = '/api/v1';

type Query = Record<string, string | number | undefined>;

function encodeBase64(bytes: Uint8Array): string {
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const encoded: string[] = [];
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index]!;
    const second = bytes[index + 1] ?? 0;
    const third = bytes[index + 2] ?? 0;
    encoded.push(
      alphabet[first >> 2]!,
      alphabet[((first & 3) << 4) | (second >> 4)]!,
      index + 1 < bytes.length
        ? alphabet[((second & 15) << 2) | (third >> 6)]!
        : '=',
      index + 2 < bytes.length ? alphabet[third & 63]! : '='
    );
  }
  return encoded.join('');
}

export interface CharacterBuilderClientOptions {
  network: NetworkClient;
  /** API origin, e.g. `http://localhost:8040` (no `/api/v1`). */
  baseUrl: string;
  /** Bearer token supplier; `forceRefresh` is true on the one retry after a 401. Null = signed out. */
  getToken: (forceRefresh?: boolean) => Promise<string | null>;
  /** Sent as `X-Client`, e.g. `web/0.1.0`. */
  clientTag?: string;
}

/** Typed REST client for characterbuilder_api. Every method returns the unwrapped `data`. */
export type GenerationSubmission = GenerateRequestInput & {
  /** Render from the approved 3D head. An uploaded portrait remains a separate likeness reference. */
  approvedHead?: string;
  /** Public URL of the exact hairstyle tile picked by the user. */
  hairstylePreviewUrl?: string;
};

export class CharacterBuilderClient {
  constructor(private readonly opts: CharacterBuilderClientOptions) {}

  private url(path: string, query?: Query): string {
    const base = this.opts.baseUrl.replace(/\/+$/, '');
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {}))
      if (v !== undefined) qs.set(k, String(v));
    const q = qs.toString();
    return `${base}${API_BASE_PATH}${path}${q ? `?${q}` : ''}`;
  }

  private async send(
    method: HttpMethod,
    path: string,
    query?: Query,
    body?: unknown,
    forceRefresh = false
  ): Promise<NetworkResponse> {
    const token = await this.opts.getToken(forceRefresh);
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;
    if (this.opts.clientTag) headers['X-Client'] = this.opts.clientTag;
    let payload: string | undefined;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    let res: NetworkResponse;
    try {
      res = await this.opts.network.request({
        method,
        url: this.url(path, query),
        headers,
        body: payload,
      });
    } catch (e) {
      throw new ApiError(
        e instanceof Error ? e.message : 'Network error',
        'NETWORK_ERROR',
        0
      );
    }
    // One token refresh after a 401.
    if (res.status === 401 && !forceRefresh) {
      return this.send(method, path, query, body, true);
    }
    return res;
  }

  private fail(res: NetworkResponse): never {
    let env: unknown;
    try {
      env = JSON.parse(new TextDecoder().decode(res.body));
    } catch {
      /* not JSON */
    }
    if (
      env &&
      typeof env === 'object' &&
      (env as { success?: unknown }).success === false
    ) {
      const f = env as {
        error?: string;
        details?: Record<string, unknown>;
      };
      throw apiErrorFrom(
        f.error ?? `HTTP ${res.status}`,
        res.status,
        f.details
      );
    }
    throw new ApiError(`HTTP ${res.status}`, 'BAD_RESPONSE', res.status);
  }

  private async json<T>(
    method: HttpMethod,
    path: string,
    query?: Query,
    body?: unknown
  ): Promise<T> {
    const res = await this.send(method, path, query, body);
    if (res.status < 200 || res.status >= 300) this.fail(res);
    try {
      const env = JSON.parse(new TextDecoder().decode(res.body)) as {
        success?: boolean;
        data?: T;
      };
      if (env.success !== true) throw new Error('not a success envelope');
      return env.data as T;
    } catch {
      throw new ApiError(
        'Malformed response envelope',
        'BAD_RESPONSE',
        res.status
      );
    }
  }

  /**
   * Like {@link json}, but for cursor-paginated endpoints: returns the whole
   * `PaginatedResponse` envelope (the `data` array AND the sibling `pagination`)
   * rather than unwrapping to `data`.
   */
  private async page<T>(
    method: HttpMethod,
    path: string,
    query?: Query
  ): Promise<PaginatedResponse<T>> {
    const res = await this.send(method, path, query);
    if (res.status < 200 || res.status >= 300) this.fail(res);
    try {
      const env = JSON.parse(
        new TextDecoder().decode(res.body)
      ) as PaginatedResponse<T>;
      if (env.success !== true) throw new Error('not a success envelope');
      return env;
    } catch {
      throw new ApiError(
        'Malformed response envelope',
        'BAD_RESPONSE',
        res.status
      );
    }
  }

  // ── me ──
  me() {
    return this.json<MeResponse>('GET', ROUTES.me);
  }

  // ── characters ──
  listCharacters(query?: { limit?: number; cursor?: string }) {
    return this.page<Character>('GET', ROUTES.characters, query);
  }
  getCharacter(id: string) {
    return this.json<Character>('GET', ROUTES.character(id));
  }
  /** Every headshot owned by a character (1:M), newest first. */
  listCharacterImages(id: string) {
    return this.json<GeneratedImage[]>('GET', ROUTES.characterImages(id));
  }
  /** Remove a headshot from a character (clears the association; keeps the image). */
  updateCharacterImageNote(id: string, imageId: string, note: string | null) {
    return this.json<GeneratedImage>(
      'PATCH',
      ROUTES.characterImage(id, imageId),
      undefined,
      { note }
    );
  }
  removeCharacterImage(id: string, imageId: string) {
    return this.json<Character>('DELETE', ROUTES.characterImage(id, imageId));
  }
  createCharacter(req: CreateCharacterRequest) {
    return this.json<Character>('POST', ROUTES.characters, undefined, req);
  }
  updateCharacter(id: string, req: UpdateCharacterRequest) {
    return this.json<Character>('PATCH', ROUTES.character(id), undefined, req);
  }
  deleteCharacter(id: string) {
    return this.json<{ deleted: boolean }>('DELETE', ROUTES.character(id));
  }

  // ── generation ──
  compose(req: ComposeRequestInput) {
    return this.json<ComposeResponse>(
      'POST',
      ROUTES.composePrompt,
      undefined,
      req
    );
  }
  /** Free-text description -> inferred (partial) FaceSpec. No credits spent. */
  describe(req: DescribeRequest) {
    return this.json<DescribeResponse>('POST', ROUTES.describe, undefined, req);
  }
  /** Uploaded headshot -> read (partial) FaceSpec via vision. No credits spent. */
  analyze(req: AnalyzeRequest) {
    return this.json<AnalyzeResponse>('POST', ROUTES.analyze, undefined, req);
  }
  /** Demographics -> per-trait probability maps (the casting odds to display). */
  getDistributions(req: DistributionRequest) {
    return this.json<DistributionResponse>(
      'POST',
      ROUTES.distributions,
      undefined,
      req
    );
  }
  private async hairstyleGuide(url: string): Promise<string | undefined> {
    try {
      const { status, headers, body } = await this.opts.network.request({
        method: 'GET',
        url,
      });
      const mime = headers['content-type']?.split(';')[0];
      if (
        status !== 200 ||
        !mime ||
        !/^image\/(webp|jpeg|png)$/.test(mime) ||
        body.length > 550_000
      )
        return undefined;
      return `data:${mime};base64,${encodeBase64(body)}`;
    } catch {
      return undefined;
    }
  }

  async generate({
    approvedHead,
    hairstylePreviewUrl,
    ...request
  }: GenerationSubmission) {
    const hairstyleReference =
      hairstylePreviewUrl && request.params?.requestedHairstyle
        ? await this.hairstyleGuide(hairstylePreviewUrl)
        : undefined;
    const submission = hairstyleReference
      ? { ...request, hairstyleReference }
      : request;
    const payload: GenerateRequestInput = approvedHead
      ? {
          ...submission,
          params: { ...request.params, headModel: true },
          referenceImage: approvedHead,
          referenceImages: request.referenceImage
            ? [request.referenceImage, ...(request.referenceImages ?? [])]
            : request.referenceImages,
        }
      : submission;
    return this.json<Generation>('POST', ROUTES.generate, undefined, payload);
  }
  /** The same grouped art style catalog used by the generation request. */
  getVisualStyles() {
    return this.json<{ groups: VisualStyleGroup[] }>(
      'GET',
      ROUTES.visualStyles
    );
  }
  /** Staged sheet generation (head / body / clothed). */
  generateSheet(req: SheetRequestInput) {
    return this.json<Generation>('POST', ROUTES.generateSheet, undefined, req);
  }
  listGenerations(query?: { limit?: number; cursor?: string }) {
    return this.page<Generation>('GET', ROUTES.generations, query);
  }
  getGeneration(id: string) {
    return this.json<Generation>('GET', ROUTES.generation(id));
  }
  /** Metadata (spec, owning character, role) for one image, by id. */
  getImage(id: string) {
    return this.json<GeneratedImage>('GET', ROUTES.imageMeta(id));
  }

  /** Fetch raw image bytes (authenticated); the app wraps them in an object URL. */
  async getImageBytes(id: string): Promise<Blob> {
    const res = await this.send('GET', ROUTES.image(id));
    if (res.status < 200 || res.status >= 300) this.fail(res);
    const type = res.headers['content-type'] ?? 'image/png';
    return new Blob([res.body as BlobPart], { type });
  }

  // ── credits ──
  getBalance() {
    return this.json<ConsumableBalanceResponse>(
      'GET',
      ROUTES.consumablesBalance
    );
  }
  getProducts() {
    return this.json<CreditProduct[]>('GET', ROUTES.consumablesProducts);
  }
  /** Dev-only: grant credits to the signed-in user (server must allow it). */
  devTopUp(credits?: number) {
    return this.json<ConsumableBalanceResponse>(
      'POST',
      ROUTES.consumablesDevTopup,
      undefined,
      { credits }
    );
  }
}
