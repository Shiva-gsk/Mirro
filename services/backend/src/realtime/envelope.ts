export const MessageType = {
  Sync: 0,
  Awareness: 1,
  Auth: 2,
  QueryAwareness: 3,
  SyncReply: 4,
  Stateless: 5,
  BroadcastStateless: 6,
  Close: 7,
  SyncStatus: 8,
  Ping: 9,
  Pong: 10,
} as const;

export const SyncType = {
  Step1: 0,
  Step2: 1,
  Update: 2,
} as const;

export interface ParsedEnvelope {
  documentName: string;
  messageType: number;
  syncType: number | null;
  byteLength: number;
}

class EnvelopeReader {
  private position = 0;

  constructor(private readonly bytes: Uint8Array) {}

  readVarUint(): number {
    let value = 0;
    let multiplier = 1;
    let byte: number;

    do {
      if (this.position >= this.bytes.length) {
        throw new Error("Truncated varuint in Hocuspocus message");
      }
      byte = this.bytes[this.position] as number;
      this.position += 1;
      value += (byte & 0x7f) * multiplier;
      multiplier *= 128;
    } while (byte & 0x80);

    return value;
  }

  readBytes(length: number): Uint8Array {
    if (!Number.isSafeInteger(length) || length < 0 || this.position + length > this.bytes.length) {
      throw new Error("Truncated payload in Hocuspocus message");
    }
    const slice = this.bytes.slice(this.position, this.position + length);
    this.position += length;
    return slice;
  }
}

function normalizeRaw(raw: Uint8Array | ArrayBuffer): Uint8Array {
  return raw instanceof Uint8Array ? raw : new Uint8Array(raw);
}

export function parseEnvelope(raw: Uint8Array | ArrayBuffer): ParsedEnvelope {
  const bytes = normalizeRaw(raw);
  const reader = new EnvelopeReader(bytes);
  const documentNameLength = reader.readVarUint();
  const documentNameBytes = reader.readBytes(documentNameLength);
  const documentName = new TextDecoder().decode(documentNameBytes);
  const messageType = reader.readVarUint();
  const syncType = messageType === MessageType.Sync ? reader.readVarUint() : null;

  return {
    documentName,
    messageType,
    syncType,
    byteLength: bytes.length,
  };
}

export function extractSyncPayload(raw: Uint8Array | ArrayBuffer): Uint8Array {
  const bytes = normalizeRaw(raw);
  const reader = new EnvelopeReader(bytes);
  const documentNameLength = reader.readVarUint();
  reader.readBytes(documentNameLength);
  const messageType = reader.readVarUint();
  if (messageType !== MessageType.Sync) {
    throw new Error(`Not a sync message: type ${messageType}`);
  }
  reader.readVarUint();
  const payloadLength = reader.readVarUint();
  return reader.readBytes(payloadLength);
}
