export interface INetTransport {
  readonly readyState: 'connecting' | 'open' | 'closed';
  sendBinary(data: ArrayBuffer | Uint8Array): void;
  sendJson(msg: unknown): void;
  onBinary(cb: (data: ArrayBuffer) => void): void;
  onJson(cb: (msg: unknown) => void): void;
  onClose(cb: (code: number, reason: string) => void): void;
  onError(cb: (err: unknown) => void): void;
  close(code?: number, reason?: string): void;
}

export class BrowserWebSocketTransport implements INetTransport {
  private readonly ws: WebSocket;
  private binaryCb: ((data: ArrayBuffer) => void) | null = null;
  private jsonCb: ((msg: unknown) => void) | null = null;
  private closeCb: ((code: number, reason: string) => void) | null = null;
  private errorCb: ((err: unknown) => void) | null = null;
  private openCb: (() => void) | null = null;

  constructor(url: string, onOpen?: () => void) {
    this.openCb = onOpen ?? null;
    this.ws = new WebSocket(url);
    this.ws.binaryType = 'arraybuffer';

    this.ws.addEventListener('open', () => {
      this.openCb?.();
    });

    this.ws.addEventListener('message', (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        this.binaryCb?.(ev.data);
      } else if (typeof ev.data === 'string') {
        try {
          const parsed = JSON.parse(ev.data) as unknown;
          this.jsonCb?.(parsed);
        } catch {
          // Ignore malformed JSON frames
        }
      }
    });

    this.ws.addEventListener('close', (ev) => {
      this.closeCb?.(ev.code, ev.reason);
    });

    this.ws.addEventListener('error', (err) => {
      this.errorCb?.(err);
    });
  }

  get readyState(): 'connecting' | 'open' | 'closed' {
    if (this.ws.readyState === WebSocket.OPEN) return 'open';
    if (this.ws.readyState === WebSocket.CONNECTING) return 'connecting';
    return 'closed';
  }

  sendBinary(data: ArrayBuffer | Uint8Array): void {
    if (this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(data);
  }

  sendJson(msg: unknown): void {
    if (this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify(msg));
  }

  onBinary(cb: (data: ArrayBuffer) => void): void {
    this.binaryCb = cb;
  }

  onJson(cb: (msg: unknown) => void): void {
    this.jsonCb = cb;
  }

  onClose(cb: (code: number, reason: string) => void): void {
    this.closeCb = cb;
  }

  onError(cb: (err: unknown) => void): void {
    this.errorCb = cb;
  }

  close(code = 1000, reason = ''): void {
    if (
      this.ws.readyState === WebSocket.OPEN ||
      this.ws.readyState === WebSocket.CONNECTING
    ) {
      this.ws.close(code, reason);
    }
  }
}
