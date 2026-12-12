let memoryToken: string | null = null;

export function setMemoryToken(token: string | null): void {
  memoryToken = token;
}

export function getMemoryToken(): string | null {
  return memoryToken;
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

// Practical RFC 5322-compatible email format check (supports plus addressing, subdomains, long TLDs)
export function isValidEmailFormat(raw: string): boolean {
  const email = normalizeEmail(raw);
  if (!email || email.length > 254) return false;
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(
    email,
  );
}

export class ApiError extends Error {
  status: number;
  code?: string;
  data: unknown;

  constructor(message: string, status: number, data?: unknown, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

const REGISTRATION_SYNC_EVENT = 'justevent:registration-mutated';

export function notifyRegistrationMutated(eventId?: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(REGISTRATION_SYNC_EVENT, { detail: { eventId } }));
}

export function subscribeRegistrationMutations(listener: (eventId?: string) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (ev: Event) => {
    const custom = ev as CustomEvent<{ eventId?: string }>;
    listener(custom.detail?.eventId);
  };
  window.addEventListener(REGISTRATION_SYNC_EVENT, handler);
  return () => window.removeEventListener(REGISTRATION_SYNC_EVENT, handler);
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-Requested-With', 'JustEvent');
  if (memoryToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers,
      credentials: 'include',
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(
      'Unable to reach the server. Please check your internet connection and try again.',
      0,
      null,
      'NETWORK_ERROR',
    );
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text };
    }
  }

  if (!response.ok) {
    const code =
      parsed && typeof parsed === 'object' && 'code' in parsed && typeof (parsed as { code: unknown }).code === 'string'
        ? (parsed as { code: string }).code
        : undefined;
    const rawMsg =
      parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : parsed && typeof parsed === 'object' && 'message' in parsed && typeof (parsed as { message: unknown }).message === 'string'
          ? (parsed as { message: string }).message
          : `Request failed (${response.status})`;

    const errMsg =
      rawMsg.includes('<!doctype') || rawMsg.includes('<html')
        ? `Server returned an unexpected response (${response.status}). Please verify API deployment.`
        : rawMsg;

    throw new ApiError(errMsg, response.status, parsed, code);
  }

  return parsed as T;
}

export function formatEventDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatEventDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatEventFee(entryFee?: number, currency = 'INR'): string {
  if (!entryFee || entryFee <= 0) return 'Free';
  const symbol = currency === 'INR' ? '₹' : currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : '$';
  return `${symbol}${entryFee.toLocaleString('en-US')}`;
}

export function getEventPhase(event: {
  status: string;
  eventDate: string;
  endDate?: string | null;
}): 'upcoming' | 'ongoing' | 'completed' | 'draft' | 'cancelled' {
  if (event.status === 'draft') return 'draft';
  if (event.status === 'cancelled') return 'cancelled';
  if (event.status === 'completed') return 'completed';
  const now = Date.now();
  const start = new Date(event.eventDate).getTime();
  const end = event.endDate ? new Date(event.endDate).getTime() : start + 4 * 60 * 60 * 1000;
  if (now >= start && now <= end) return 'ongoing';
  if (now > end) return 'completed';
  return 'upcoming';
}

export function formatRelativeTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diffMs = Date.now() - d.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return formatEventDate(iso);
}

export const EVENT_CATEGORIES = [
  'Technology',
  'College & University',
  'Education & Career',
  'Sports & Fitness',
  'Cultural & Entertainment',
  'Business & Entrepreneurship',
  'Social & Community',
] as const;

export const PRESET_EVENT_IMAGES = [
  { label: 'Tech Summit Hall', url: '/src/assets/images/event_tech_summit_1797058810350.jpg' },
  { label: 'Builders Hackathon', url: '/src/assets/images/event_ai_hackathon_1797058811863.jpg' },
  { label: 'Design & Studio Lab', url: '/src/assets/images/event_design_workshop_1797058812236.jpg' },
  { label: 'Business & Pitch Forum', url: '/src/assets/images/event_founder_forum_1797058812441.jpg' },
  { label: 'Campus Cultural Fest', url: '/src/assets/images/event_college_fest_1797063766293.jpg' },
  { label: 'Sports Championship', url: '/src/assets/images/event_sports_stadium_1797063766809.jpg' },
  { label: 'Live Music Stage', url: '/src/assets/images/event_music_festival_1797063767110.jpg' },
  { label: 'Community Impact Drive', url: '/src/assets/images/event_community_drive_1797063765791.jpg' },
] as const;
