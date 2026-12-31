import { sanitizeRoomCode } from './protocol';

export interface ParsedInviteParams {
  roomCode: string | null;
  spectate: boolean;
  autoJoin: boolean;
}

function parseBoolFlag(val: string | null): boolean {
  if (!val) return false;
  const norm = val.trim().toLowerCase();
  return norm === '1' || norm === 'true' || norm === 'yes';
}

export function parseInviteParams(search: string): ParsedInviteParams {
  const params = new URLSearchParams(search);
  const cleaned = sanitizeRoomCode(params.get('room') ?? '').slice(0, 4);
  const roomCode = cleaned.length === 4 ? cleaned : null;
  return {
    roomCode,
    spectate: parseBoolFlag(params.get('spectate')),
    autoJoin: parseBoolFlag(params.get('auto')),
  };
}

export function buildRoomInviteUrl(
  baseHref: string,
  code: string,
  opts?: { spectate?: boolean }
): string {
  const cleaned = sanitizeRoomCode(code).slice(0, 4);
  if (cleaned.length !== 4) {
    throw new Error('Room code must be 4 alphanumeric characters.');
  }
  const url = new URL(baseHref);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', cleaned);
  if (opts?.spectate) {
    url.searchParams.set('spectate', '1');
  }
  return url.toString();
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document === 'undefined' || !document.body || typeof document.createElement !== 'function') {
    return false;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  ta.style.pointerEvents = 'none';
  document.body.appendChild(ta);
  try {
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    return typeof document.execCommand === 'function' ? Boolean(document.execCommand('copy')) : false;
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}
