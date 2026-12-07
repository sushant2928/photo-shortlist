export const functions = ['Haldi', 'Mehendi', 'Sangeet', 'Wedding', 'Reception'] as const;
export const lists = ['Main Album', 'Bride’s Parents', 'Groom’s Parents'] as const;
export const sides = ['Bride’s Side', 'Groom’s Side'] as const;
export const choices = ['yes', 'maybe', 'skip'] as const;
export const localActor = 'this-phone';

export type WeddingFunction = (typeof functions)[number] | `custom-${string}`;
export type FunctionName = { id: WeddingFunction; name: string };
export type AlbumList = (typeof lists)[number];
export type Side = (typeof sides)[number];
export type Choice = (typeof choices)[number];
export type Decision = Choice | null;

export type Photo = {
  id: string;
  digest: string;
  filename: string;
  source: string;
  relativePath: string;
  sourceRef?: string;
  event: WeddingFunction;
  preview: string;
  original?: string;
};

export type Vote = {
  photoId: string;
  list: AlbumList;
  memberId: string;
  decision: Decision;
  version: number;
};
export type VoteEdit = Pick<Vote, 'photoId' | 'list' | 'decision'> & {
  opId: string;
  baseVersion: number;
};
export type Member = { id: string; name: string; side: Side | null; role: 'organiser' | 'guest' };
export type Person = {
  id: string;
  name: string | null;
  photoIds: string[];
  cover?: string;
  starred?: boolean;
};
export type Goal = { target: number; events: Partial<Record<WeddingFunction, number>> };
export type Final = { revision: number; photoIds: string[]; approvedAt: string };
export type Album = {
  id: string;
  title: string;
  mode: 'local' | 'shared';
  ownerId: string;
  expiresAt: string | null;
  partnerId: string | null;
  faceConsent: boolean;
  faceProgress?: { scanned: number; total: number; failed?: number };
  functionNames?: FunctionName[];
  photos: Photo[];
  members: Member[];
  people: Person[];
  votes: Vote[];
  goals: Record<AlbumList, Goal>;
  finals: Partial<Record<AlbumList, Final>>;
  revision: number;
};

export function makeGoals(target = 150): Album['goals'] {
  return {
    'Main Album': { target, events: {} },
    'Bride’s Parents': { target, events: {} },
    'Groom’s Parents': { target, events: {} },
  };
}

export function albumFunctions(album: Pick<Album, 'functionNames'>): FunctionName[] {
  const names = new Map<WeddingFunction, string>(functions.map((name) => [name, name]));
  for (const { id, name } of album.functionNames ?? []) names.set(id, name);
  return Array.from(names, ([id, name]) => ({ id, name }));
}

export function parseFunctionName(id: unknown, input: unknown): FunctionName {
  if (
    typeof id !== 'string' ||
    (!(functions as readonly string[]).includes(id) &&
      !/^custom-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
  )
    throw new Error('Choose a wedding function.');
  if (typeof input !== 'string' || /[\x00-\x1f\x7f]/.test(input))
    throw new Error('Enter a function name.');
  const name = input.trim().normalize();
  if (!name || name.length > 60) throw new Error('Enter a function name of up to 60 characters.');
  return { id: id as WeddingFunction, name };
}

export function withFunctionName(album: Pick<Album, 'functionNames'>, key: unknown, input: unknown) {
  const { id, name } = parseFunctionName(key, input);
  if (
    albumFunctions(album).some((item) => item.id !== id && item.name.toLowerCase() === name.toLowerCase())
  )
    throw new Error('That function name is already used.');
  const names = new Map((album.functionNames ?? []).map((item) => [item.id, item.name]));
  names.set(id, name);
  return Array.from(names, ([id, name]) => ({ id, name }));
}

export function goalStatus(count: number, target: number) {
  const delta = count - target;
  return {
    over: delta > 0,
    text: delta > 0 ? `${delta} over goal` : delta === 0 ? 'Goal reached' : `${-delta} to go`,
  };
}

export function parseGoal(input: string) {
  const target = Number(input);
  if (!/^[1-9]\d*$/.test(input.trim()) || !Number.isSafeInteger(target) || target > 100_000) {
    throw new Error('Enter a photo goal from 1 to 100,000.');
  }
  return target;
}

export function eventFromPath(path: string): WeddingFunction {
  const words = path.toLowerCase().replace(/[^a-z]+/g, ' ');
  if (/\b(haldi|pithi)\b/.test(words)) return 'Haldi';
  if (/\b(mehendi|mehndi|henna)\b/.test(words)) return 'Mehendi';
  if (/\bsangeet\b/.test(words)) return 'Sangeet';
  if (/\breception\b/.test(words)) return 'Reception';
  return 'Wedding';
}

export type ViewFilter = 'All photos' | 'Unreviewed' | 'Shortlisted' | 'Maybe' | 'Both partners' | Side;

export function listVotes(votes: Vote[], list: AlbumList) {
  const grouped = new Map<string, Vote[]>();
  for (const vote of votes) {
    if (vote.list !== list) continue;
    const existing = grouped.get(vote.photoId);
    if (existing) existing.push(vote);
    else grouped.set(vote.photoId, [vote]);
  }
  return grouped;
}

export function shortlist(album: Album, list: AlbumList): string[] {
  const ids = new Set(
    album.votes.filter((v) => v.list === list && v.decision === 'yes').map((v) => v.photoId),
  );
  return album.photos.filter((photo) => ids.has(photo.id)).map((photo) => photo.id);
}

export function photoView(album: Album, list: AlbumList, actor: string, filter: ViewFilter) {
  const grouped = listVotes(album.votes, list);
  const members = new Map(album.members.map((m) => [m.id, m]));
  return album.photos
    .map((photo) => {
      const votes = grouped.get(photo.id) ?? [];
      return {
        photo,
        mine: votes.find((v) => v.memberId === actor)?.decision ?? null,
        pickers: votes
          .filter((v) => v.decision === 'yes')
          .map((v) => members.get(v.memberId))
          .filter((m): m is Member => Boolean(m)),
      };
    })
    .filter(({ mine, pickers }) => {
      switch (filter) {
        case 'Unreviewed':
          return mine === null;
        case 'Shortlisted':
          return pickers.length > 0;
        case 'Maybe':
          return mine === 'maybe';
        case 'Both partners':
          return Boolean(
            album.partnerId &&
            pickers.some((m) => m.id === album.ownerId) &&
            pickers.some((m) => m.id === album.partnerId),
          );
        case 'Bride’s Side':
        case 'Groom’s Side':
          return pickers.some((m) => m.side === filter);
        default:
          return true;
      }
    });
}
