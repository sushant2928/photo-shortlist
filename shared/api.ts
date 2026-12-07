import type {
  Album,
  AlbumList,
  Final,
  Goal,
  Member,
  Photo,
  Side,
  Vote,
  VoteEdit,
  WeddingFunction,
} from './domain.ts';

export type Offer = {
  photoLimit: number;
  months: number;
  testCheckout: boolean;
  india: boolean;
  global: boolean;
  driveClientId: string | null;
  driveApiKey: string | null;
};
export type Session = { id: string; name: string; kind: 'organiser' | 'guest'; albumId?: string };
export type Summary = Pick<Album, 'id' | 'title' | 'expiresAt'> & { paid: boolean; photos: number };
export type Checkout =
  { kind: 'stripe'; url: string } | { kind: 'razorpay'; order: string; key: string; amount: number };
export type UploadMeta = Omit<Photo, 'preview' | 'original'>;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export class Api {
  constructor(
    readonly base = '',
    private readonly bearer?: () => string | null,
  ) {}
  url(path: string) {
    return this.base.replace(/\/$/, '') + path;
  }
  async request<T>(
    path: string,
    method = 'GET',
    data?: unknown,
    headers?: Record<string, string>,
  ): Promise<T> {
    const token = this.bearer?.();
    const binary = data instanceof Uint8Array || (typeof Blob !== 'undefined' && data instanceof Blob);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    let response: Response;
    try {
      response = await fetch(this.url('/api' + path), {
        method,
        credentials: 'same-origin',
        signal: controller.signal,
        headers: {
          ...(data !== undefined ? { 'Content-Type': binary ? 'image/jpeg' : 'application/json' } : {}),
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          ...headers,
        },
        body: data === undefined ? undefined : binary ? (data as BodyInit) : JSON.stringify(data),
      });
    } finally {
      clearTimeout(timer);
    }
    const result = await response
      .json()
      .catch(() => ({ error: 'The service returned an unreadable response.' }));
    if (!response.ok)
      throw new ApiError(result.error || 'This request could not be completed.', response.status);
    return result as T;
  }
  offer() {
    return this.request<Offer>('/offer');
  }
  session() {
    return this.request<Session>('/me');
  }
  auth(email: string, password: string, name: string, create: boolean, device = false) {
    return this.request<{ member: Session; token?: string }>(
      '/auth/' + (create ? 'create' : 'login'),
      'POST',
      { email, password, name, device },
    );
  }
  logout() {
    return this.request<object>('/auth/logout', 'POST');
  }
  albums() {
    return this.request<Summary[]>('/albums');
  }
  album(id: string, after?: number) {
    return this.request<Album | null>(`/albums/${id}${after === undefined ? '' : '?after=' + after}`);
  }
  create(id: string, title: string, goals?: Album['goals'], functionNames?: Album['functionNames']) {
    return this.request<Summary>('/albums', 'POST', { id, title, goals, functionNames });
  }
  checkout(id: string, market: 'india' | 'global') {
    return this.request<Checkout>(`/albums/${id}/checkout`, 'POST', { market });
  }
  confirmPayment(id: string, payment: object) {
    return this.request<Summary>(`/albums/${id}/payment`, 'POST', payment);
  }
  testPurchase(id: string) {
    return this.request<Summary>(`/albums/${id}/test-payment`, 'POST');
  }
  invite(id: string) {
    return this.request<{ code: string; pin: string }>(`/albums/${id}/invite`, 'POST');
  }
  join(code: string, pin: string, name: string, side: Side) {
    return this.request<{ member: Session; album: string }>(`/invite/${code}`, 'POST', {
      pin,
      name,
      side,
    });
  }
  upload(id: string, photo: UploadMeta, bytes: Blob | Uint8Array) {
    return this.request<{ id: string; duplicate: boolean }>(
      `/albums/${id}/previews/${photo.id}`,
      'PUT',
      bytes,
      { 'X-Photo': encodeURIComponent(JSON.stringify(photo)) },
    );
  }
  vote(id: string, vote: VoteEdit) {
    return this.request<{ vote: Vote; applied: boolean }>(`/albums/${id}/vote`, 'PUT', vote);
  }
  goal(id: string, list: AlbumList, goal: Goal) {
    return this.request<object>(`/albums/${id}/goal`, 'PUT', { list, goal });
  }
  event(id: string, photoId: string, event: WeddingFunction) {
    return this.request<object>(`/albums/${id}/event`, 'PUT', { photoId, event });
  }
  functionName(id: string, functionId: WeddingFunction, name: string) {
    return this.request<object>(`/albums/${id}/function-name`, 'PUT', { functionId, name });
  }
  partner(id: string, memberId: Member['id'] | null) {
    return this.request<object>(`/albums/${id}/partner`, 'PUT', { memberId });
  }
  consent(id: string, enabled: boolean) {
    return this.request<object>(`/albums/${id}/consent`, 'PUT', { enabled });
  }
  person(
    id: string,
    change: {
      personId: string;
      name?: string;
      star?: boolean;
      mergeInto?: string;
      removePhoto?: string;
    },
  ) {
    return this.request<object>(`/albums/${id}/person`, 'PUT', change);
  }
  approve(id: string, list: AlbumList, photoIds: string[]) {
    return this.request<Final>(`/albums/${id}/approve`, 'POST', { list, photoIds });
  }
  exported(id: string) {
    return this.request<{ inquiry: string }>(`/albums/${id}/exported`, 'POST');
  }
  remove(id: string) {
    return this.request<object>(`/albums/${id}`, 'DELETE');
  }
}
