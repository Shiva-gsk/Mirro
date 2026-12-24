export interface OutgoingSyncHeader {
  messageType: number;
  syncType: number | null;
}

export function parseOutgoingSyncHeader(
  raw: Uint8Array | ArrayBuffer,
): OutgoingSyncHeader | null {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  let pos = 0;

  const readVarUint = (): number => {
    let value = 0;
    let multiplier = 1;
    let byte: number;
    do {
      if (pos >= bytes.length) {
        throw new Error("Truncated varuint");
      }
      byte = bytes[pos] as number;
      pos += 1;
      value += (byte & 0x7f) * multiplier;
      multiplier *= 128;
    } while (byte & 0x80);
    return value;
  };

  try {
    const docNameLength = readVarUint();
    if (pos + docNameLength > bytes.length) {
      return null;
    }
    pos += docNameLength;
    const messageType = readVarUint();
    const syncType = messageType === 0 ? readVarUint() : null;
    return { messageType, syncType };
  } catch {
    return null;
  }
}

export function createCountingWebSocketClass(
  onSyncSent: () => void,
  BaseWebSocket: typeof WebSocket = globalThis.WebSocket,
): typeof WebSocket {
  return class CountingWebSocket extends BaseWebSocket {
    override send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
      if (data instanceof Uint8Array || data instanceof ArrayBuffer) {
        const header = parseOutgoingSyncHeader(data);
        if (header && header.messageType === 0 && (header.syncType === 1 || header.syncType === 2)) {
          onSyncSent();
        }
      } else if (ArrayBuffer.isView(data)) {
        const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        const header = parseOutgoingSyncHeader(view);
        if (header && header.messageType === 0 && (header.syncType === 1 || header.syncType === 2)) {
          onSyncSent();
        }
      }
      super.send(data);
    }
  };
}
