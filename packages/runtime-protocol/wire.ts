


export interface SidecarOfficeExtractImage {
  path: string;
  mediaType: string;
  format: string;
  alt?: string;
  sheet?: string;
  anchor?: string;
}

export interface SidecarOfficeExtractStats {
  sheets: number;
  cells: number;
  slides: number;
  paragraphs: number;
  imagesTotal: number;
  truncated: boolean;
}








export interface SidecarOfficeExtractState {
  requestId: string;
  ok: boolean;
  text: string;
  
  textPath?: string;
  
  textChars?: number;
  warnings: string[];
  stats?: SidecarOfficeExtractStats;
  images: SidecarOfficeExtractImage[];
  error?: { code: string; message: string };
}





export const STORAGE_UPGRADING = 'upgrading';








export const STORAGE_UPGRADE_STATUS_OPERATION = 'storage_upgrade_status';












export interface StorageUpgradeStatus {
  phase: 'importing' | 'starting' | 'ready' | 'failed';
  done: number;
  total: number;
  failed: number;
  activity?: {
    stage: 'reading' | 'payloads' | 'writing' | 'verifying' | 'projecting' | 'publishing';
    processed: number;
    total: number | null;
  };
}








export interface SessionRepairResult {
  mode: 'truncate' | 'convert';
  keepFrames: number;
  dropFrames: number;
  keepCommit: number;
  missingPayloads: number;
  quarantine?: string;
  frames?: number;
}

interface PayloadCodec<P> {
  encode(payload: P): Uint8Array;
  decode(fields: MessageFields): P;
}

function properties<T extends object>(members: { [K in keyof T]: PayloadCodec<T[K]> }): PayloadCodec<T> {
  return {
    encode(body) {
      const parts: Uint8Array[] = [];
      for (const key in members) parts.push(members[key].encode(body[key]));
      return parts.length === 1 ? parts[0] : concat(...parts);
    },
    decode(fields) {
      const payload = {} as T;
      for (const key in members) payload[key] = members[key].decode(fields);
      return payload;
    },
  };
}

function text(tag: number): PayloadCodec<string> {
  return { encode: (value) => fieldString(tag, value), decode: (fields) => fields.string(tag) ?? '' };
}

function bytes(tag: number): PayloadCodec<Uint8Array> {
  return { encode: (value) => fieldBytes(tag, value), decode: (fields) => fields.bytes(tag) ?? new Uint8Array() };
}

function uint(tag: number): PayloadCodec<number> {
  return { encode: (value) => fieldUint(tag, value), decode: (fields) => fields.number(tag) };
}

function bool(tag: number): PayloadCodec<boolean> {
  return { encode: (value) => fieldUint(tag, value ? 1 : 0), decode: (fields) => fields.bool(tag) };
}

const emptyPayload = properties({});
const commandPayload = properties({ operation: text(1), payload: bytes(2) });

function optional<K extends string, V>(key: K, value: V | undefined) {
  return value === undefined ? {} : { [key]: value };
}

function message<P>(tag: number, payload: PayloadCodec<P>) {
  return { tag, payload };
}

const officeStats = properties<SidecarOfficeExtractStats>({
  sheets: uint(1),
  cells: uint(2),
  slides: uint(3),
  paragraphs: uint(4),
  imagesTotal: uint(5),
  truncated: {
    encode: (value) => value ? fieldUint(6, 1) : new Uint8Array(),
    decode: (fields) => fields.bool(6),
  },
});

const messages = {
  hello: message<{ token: string; clientId?: string }>(10, {
    encode: (body) =>
      concat(fieldString(1, body.token), body.clientId ? fieldString(2, body.clientId) : new Uint8Array()),
    decode: (fields) => ({
      token: fields.string(1) ?? '',
      ...optional('clientId', fields.string(2) || undefined),
    }),
  }),
  health: message(11, emptyPayload),
  shutdown: message(12, emptyPayload),
  ping: message(13, emptyPayload),
  admit_run: message<{ bodyHash: string; runId: string; queueItemJson?: Uint8Array; runJson?: Uint8Array }>(
    14,
    {
      encode: (body) =>
        concat(
          fieldString(1, body.bodyHash),
          fieldString(2, body.runId),
          body.queueItemJson ? fieldBytes(3, body.queueItemJson) : new Uint8Array(),
          body.runJson ? fieldBytes(4, body.runJson) : new Uint8Array(),
        ),
      decode: (fields) => ({
        bodyHash: fields.string(1) ?? '',
        runId: fields.string(2) ?? '',
        ...optional('queueItemJson', fields.bytes(3)),
        ...optional('runJson', fields.bytes(4)),
      }),
    },
  ),
  append_stream: message<{
    runId: string;
    producerId: string;
    producerSequence: number;
    events: Array<{ kind: string; payload: Uint8Array }>;
    durability?: 'sync' | 'group_commit' | 'ephemeral';
  }>(15, {
    encode: (body) =>
      concat(
        fieldString(1, body.runId),
        fieldString(2, body.producerId),
        fieldUint(3, body.producerSequence),
        ...body.events.map((event) =>
          fieldBytes(4, concat(fieldString(1, event.kind), fieldBytes(2, event.payload))),
        ),
        body.durability === undefined
          ? new Uint8Array()
          : fieldUint(5, body.durability === 'group_commit' ? 1 : body.durability === 'ephemeral' ? 2 : 0),
      ),
    decode: (fields) => ({
      runId: fields.string(1) ?? '',
      producerId: fields.string(2) ?? '',
      producerSequence: fields.number(3),
      durability: decodeDurability(fields.number(5)),
      events: fields.repeated(4).map((item) => {
        const event = new MessageFields(item.value as Uint8Array);
        return { kind: event.string(1) ?? '', payload: event.bytes(2) ?? new Uint8Array() };
      }),
    }),
  }),
  snapshot: message(16, emptyPayload),
  replay: message(17, properties({ after: uint(1) })),
  subscribe: message(18, properties({ after: uint(1) })),
  ready: message(19, properties({
    protocol: text(1),
    transport: text(2),
    capabilities: {
      encode: (values: string[]) => concat(...values.map((value) => fieldString(3, value))),
      decode: (fields) => fields.repeated(3).map((item) => decodeUtf8(item.value as Uint8Array)),
    },
  })),
  health_response: message(20, properties({ ok: bool(1), protocol: text(2) })),
  pong: message(21, emptyPayload),
  ack: message(22, properties({ request: text(1) })),
  error: message<{ code: string; message: string; expected?: number; actual?: number; kind?: string }>(23, {
    encode: (body) =>
      concat(
        fieldString(1, body.code),
        fieldString(2, body.message),
        body.expected === undefined ? new Uint8Array() : fieldUint(3, body.expected),
        body.actual === undefined ? new Uint8Array() : fieldUint(4, body.actual),
      ),
    decode: (fields) => {
      const kind = fields.string(5);
      return {
        code: fields.string(1) ?? '',
        message: fields.string(2) ?? '',
        expected: fields.first(3) === undefined ? undefined : fields.number(3),
        actual: fields.first(4) === undefined ? undefined : fields.number(4),
        ...optional('kind', kind || undefined),
      };
    },
  }),
  run_admission: message(24, properties({ runId: text(1), epoch: uint(2), revision: uint(3), reused: bool(4) })),
  snapshot_response: message<{
    epoch: number;
    revision: number;
    activeRunId?: string;
    cursor: number;
    retainedFrom: number;
  }>(25, {
    encode: (body) =>
      concat(
        fieldUint(1, body.epoch),
        fieldUint(2, body.revision),
        body.activeRunId === undefined ? new Uint8Array() : fieldString(3, body.activeRunId),
        fieldUint(4, body.cursor),
        fieldUint(5, body.retainedFrom),
      ),
    decode: (fields) => ({
      epoch: fields.number(1),
      revision: fields.number(2),
      activeRunId: fields.string(3),
      cursor: fields.number(4),
      retainedFrom: fields.number(5),
    }),
  }),
  event_batch: message<{
    events: Array<{
      sequence: number;
      runId: string;
      kind: string;
      payload: Uint8Array;
      ephemeral?: boolean;
    }>;
  }>(26, {
    encode: (body) =>
      concat(
        ...body.events.map((event) =>
          fieldBytes(
            1,
            concat(
              fieldUint(1, event.sequence),
              fieldString(2, event.runId),
              fieldString(3, event.kind),
              fieldBytes(4, event.payload),
              event.ephemeral ? fieldUint(5, 1) : new Uint8Array(),
            ),
          ),
        ),
      ),
    decode: (fields) => ({
      events: fields.repeated(1).map((item) => {
        const event = new MessageFields(item.value as Uint8Array);
        return {
          sequence: event.number(1),
          runId: event.string(2) ?? '',
          kind: event.string(3) ?? '',
          payload: event.bytes(4) ?? new Uint8Array(),
          ...(event.bool(5) ? { ephemeral: true } : {}),
        };
      }),
    }),
  }),
  finish_run: message<{ runId: string; status: string; runJson?: Uint8Array }>(27, {
    encode: (body) =>
      concat(
        fieldString(1, body.runId),
        fieldString(2, body.status),
        body.runJson ? fieldBytes(3, body.runJson) : new Uint8Array(),
      ),
    decode: (fields) => ({
      runId: fields.string(1) ?? '',
      status: fields.string(2) ?? '',
      ...optional('runJson', fields.bytes(3)),
    }),
  }),
  issue_ticket: message(28, properties({ clientId: text(1) })),
  ticket: message(29, properties({ token: text(1), expiresAtMs: uint(2) })),
  credit: message(30, properties({ throughSequence: uint(1) })),
  seed_ui: message(31, properties({ sessionJson: bytes(1) })),
  ui_snapshot: message(32, emptyPayload),
  ui_snapshot_response: message(33, properties({ snapshotJson: bytes(1) })),
  activate_run: message(34, properties({ runJson: bytes(1) })),
  queue_mutation: message(35, commandPayload),
  queue_read: message(36, emptyPayload),
  queue_state: message(37, properties({ queueJson: bytes(1) })),
  control_command: message(38, commandPayload),
  control_state: message(39, properties({ stateJson: bytes(1) })),
  history_command: message(40, commandPayload),
  history_state: message(41, properties({ stateJson: bytes(1) })),
  session_list: message<{ after?: string; id?: string; view?: string }>(42, {
    encode: (body) =>
      concat(
        body.after ? fieldString(1, body.after) : new Uint8Array(),
        body.id ? fieldString(2, body.id) : new Uint8Array(),
        body.view ? fieldString(3, body.view) : new Uint8Array(),
      ),
    decode: (fields) => ({
      ...optional('after', fields.string(1) || undefined),
      ...optional('id', fields.string(2) || undefined),
      ...optional('view', fields.string(3) || undefined),
    }),
  }),
  session_list_response: message(43, properties({ sessionsJson: bytes(1) })),
  import_projection: message(44, properties({ snapshotJson: bytes(1) })),
  import_projection_response: message(45, properties({ snapshotJson: bytes(1) })),
  import_stream: message(46, properties({ eventsJson: bytes(1) })),
  import_stream_response: message(47, properties({ snapshotJson: bytes(1) })),
  workspace_index_command: message(48, commandPayload),
  workspace_index_state: message(49, properties({ stateJson: bytes(1) })),
  record_state: message(50, emptyPayload),
  record_state_response: message(51, properties({ stateJson: bytes(1) })),
  file_edit_command: message<{ operation: 'check' | 'apply'; payload: Uint8Array }>(52, {
    encode: commandPayload.encode,
    decode: (fields) => ({
      operation: fields.string(1) === 'check' ? 'check' : 'apply',
      payload: fields.bytes(2) ?? new Uint8Array(),
    }),
  }),
  file_edit_state: message(53, properties({ stateJson: bytes(1) })),
  office_extract_command: message(54, properties({ requestId: text(1), filename: text(2), mediaType: text(3), path: text(4) })),
  office_extract_state: message<SidecarOfficeExtractState>(55, {
    encode: officeStatePayload,
    decode: decodeOfficeState,
  }),
  flow_command: message(56, commandPayload),
  flow_state: message(57, properties({ stateJson: bytes(1) })),
  session_repair: message<{ dryRun: boolean }>(60, {
    encode: (body) => fieldUint(1, body.dryRun ? 1 : 0),
    decode: (fields) => ({ dryRun: fields.first(1) === undefined || fields.bool(1) }),
  }),
  session_repair_state: message(61, properties({ resultJson: bytes(1) })),
};

type BodyName = keyof typeof messages;
type Payloads = { [K in BodyName]: ReturnType<(typeof messages)[K]['payload']['decode']> };
type TaggedBody<K extends BodyName> = { [T in K]: { type: T } & Payloads[T] }[K];
export type SidecarBody = TaggedBody<BodyName>;

const codecs: { [K in BodyName]: { tag: number; payload: PayloadCodec<Payloads[K]> } } = messages;

function indexTags<K extends string>(entries: Record<K, { tag: number }>) {
  const types = new Map<number, K>();
  for (const type in entries) types.set(entries[type].tag, type);
  return types;
}

const bodyTypes = indexTags(messages);

function encodeBody<K extends BodyName>(body: TaggedBody<K>): Uint8Array {
  const { tag, payload } = codecs[body.type];
  return fieldBytes(tag, payload.encode(body));
}

function readBody<K extends BodyName>(type: K, fields: MessageFields): TaggedBody<K> {
  return { type, ...codecs[type].payload.decode(fields) };
}

export interface SidecarEnvelope {
  requestId: string;
  sessionId: string;
  epoch: number;
  revision: number;
  body: SidecarBody;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((total, part) => total + part.length, 0);
  const result = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function decodeUtf8(value: Uint8Array): string {
  return new TextDecoder().decode(value);
}

function varint(value: number | bigint): Uint8Array {
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) throw new Error('Invalid unsigned protobuf integer.');
  let current = BigInt(value);
  if (current < 0n || current > 0xffffffffffffffffn) throw new Error('Protobuf uint64 overflow.');
  const bytes: number[] = [];
  do {
    let byte = Number(current & 0x7fn);
    current >>= 7n;
    if (current) byte |= 0x80;
    bytes.push(byte);
  } while (current);
  return Uint8Array.from(bytes);
}

function fieldBytes(field: number, value: Uint8Array): Uint8Array {
  return concat(varint((field << 3) | 2), varint(value.length), value);
}

function fieldString(field: number, value: string): Uint8Array {
  return fieldBytes(field, utf8(value));
}

function fieldUint(field: number, value: number): Uint8Array {
  return concat(varint(field << 3), varint(value));
}

function officeImagePayload(image: SidecarOfficeExtractImage): Uint8Array {
  return concat(
    fieldString(1, image.path),
    fieldString(2, image.mediaType),
    fieldString(3, image.format),
    image.alt === undefined ? new Uint8Array() : fieldString(4, image.alt),
    image.sheet === undefined ? new Uint8Array() : fieldString(5, image.sheet),
    image.anchor === undefined ? new Uint8Array() : fieldString(6, image.anchor),
  );
}

function officeStatePayload(state: SidecarOfficeExtractState): Uint8Array {
  return concat(
    fieldString(1, state.requestId),
    fieldUint(2, state.ok ? 1 : 0),
    fieldString(3, state.text),
    ...state.warnings.map((warning) => fieldString(4, warning)),
    state.stats === undefined ? new Uint8Array() : fieldBytes(5, officeStats.encode(state.stats)),
    ...state.images.map((image) => fieldBytes(6, officeImagePayload(image))),
    state.error === undefined
      ? new Uint8Array()
      : fieldBytes(7, concat(fieldString(1, state.error.code), fieldString(2, state.error.message))),
    state.textPath === undefined ? new Uint8Array() : fieldString(8, state.textPath),
    state.textChars === undefined ? new Uint8Array() : fieldUint(9, state.textChars),
  );
}

function decodeOfficeImage(bytes: Uint8Array): SidecarOfficeExtractImage {
  const fields = new MessageFields(bytes);
  const alt = fields.string(4);
  const sheet = fields.string(5);
  const anchor = fields.string(6);
  return {
    path: fields.string(1) ?? '',
    mediaType: fields.string(2) ?? '',
    format: fields.string(3) ?? '',
    ...optional('alt', alt),
    ...optional('sheet', sheet),
    ...optional('anchor', anchor),
  };
}

function decodeOfficeState(fields: MessageFields): SidecarOfficeExtractState {
  const stats = fields.bytes(5);
  const errorBytes = fields.bytes(7);
  const error = errorBytes === undefined ? undefined : new MessageFields(errorBytes);
  const textPath = fields.string(8);
  return {
    requestId: fields.string(1) ?? '',
    ok: fields.bool(2),
    text: fields.string(3) ?? '',
    ...optional('textPath', textPath),
    textChars: fields.number(9),
    warnings: fields.repeated(4).map((item) => decodeUtf8(item.value as Uint8Array)),
    ...(stats === undefined ? {} : { stats: officeStats.decode(new MessageFields(stats)) }),
    images: fields.repeated(6).map((item) => decodeOfficeImage(item.value as Uint8Array)),
    ...(error === undefined
      ? {}
      : { error: { code: error.string(1) ?? '', message: error.string(2) ?? '' } }),
  };
}

export function encodeEnvelope(envelope: SidecarEnvelope): Uint8Array {
  return concat(
    envelope.requestId ? fieldString(1, envelope.requestId) : new Uint8Array(),
    envelope.sessionId ? fieldString(2, envelope.sessionId) : new Uint8Array(),
    envelope.epoch ? fieldUint(3, envelope.epoch) : new Uint8Array(),
    envelope.revision ? fieldUint(4, envelope.revision) : new Uint8Array(),
    encodeBody(envelope.body),
  );
}

type Field = { field: number; wire: number; value: Uint8Array | bigint };

function readVarint(bytes: Uint8Array, offset: { value: number }): bigint {
  let result = 0n;
  let shift = 0n;
  while (offset.value < bytes.length) {
    const byte = bytes[offset.value++];
    if (shift > 63n || (shift === 63n && byte > 1)) throw new Error('Protobuf uint64 overflow.');
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return result;
    shift += 7n;
  }
  throw new Error('Truncated sidecar protobuf varint.');
}

function readFields(bytes: Uint8Array): Field[] {
  const fields: Field[] = [];
  const offset = { value: 0 };
  while (offset.value < bytes.length) {
    const key = Number(readVarint(bytes, offset));
    if (!Number.isSafeInteger(key) || key < 8 || key > 0xffffffff) throw new Error('Invalid protobuf field key.');
    const field = key >>> 3;
    const wire = key & 7;
    if (wire === 0) {
      fields.push({ field, wire, value: readVarint(bytes, offset) });
    } else if (wire === 2) {
      const length = Number(readVarint(bytes, offset));
      const end = offset.value + length;
      if (end > bytes.length) throw new Error('Truncated sidecar protobuf bytes field.');
      fields.push({ field, wire, value: bytes.slice(offset.value, end) });
      offset.value = end;
    } else if (wire === 1) {
      if (offset.value + 8 > bytes.length) throw new Error('Truncated protobuf fixed64.');
      fields.push({ field, wire, value: bytes.slice(offset.value, offset.value + 8) });
      offset.value += 8;
    } else if (wire === 5) {
      if (offset.value + 4 > bytes.length) throw new Error('Truncated protobuf fixed32.');
      fields.push({ field, wire, value: bytes.slice(offset.value, offset.value + 4) });
      offset.value += 4;
    } else {
      throw new Error(`Unsupported sidecar protobuf wire type ${wire}.`);
    }
  }
  return fields;
}

class MessageFields {
  private parsed?: Field[];

  private readonly data: Uint8Array;

  constructor(data: Uint8Array) {
    this.data = data;
  }

  all(): Field[] {
    return this.parsed ??= readFields(this.data);
  }

  repeated(field: number): Field[] {
    return this.all().filter((item) => item.field === field);
  }

  first(field: number): Field['value'] | undefined {
    return this.all().find((item) => item.field === field)?.value;
  }

  bytes(field: number): Uint8Array | undefined {
    const value = this.first(field);
    return value instanceof Uint8Array ? value : undefined;
  }

  string(field: number): string | undefined {
    const value = this.bytes(field);
    return value === undefined ? undefined : decodeUtf8(value);
  }

  number(field: number): number {
    const value = this.first(field);
    if (typeof value === 'bigint' && value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Protobuf integer exceeds the JavaScript safe range.');
    return typeof value === 'bigint' ? Number(value) : 0;
  }

  bool(field: number): boolean {
    return this.number(field) !== 0;
  }
}

function decodeBody(field: number, bytes: Uint8Array): SidecarBody {
  const type = bodyTypes.get(field);
  if (type === undefined) throw new Error(`Unsupported sidecar response body field ${field}.`);
  return readBody(type, new MessageFields(bytes));
}

function decodeDurability(value: number): 'sync' | 'group_commit' | 'ephemeral' {
  return value === 1 ? 'group_commit' : value === 2 ? 'ephemeral' : 'sync';
}

export function decodeEnvelope(bytes: Uint8Array): SidecarEnvelope {
  const fields = new MessageFields(bytes);
  const bodyField = fields.all().slice().reverse().find((item) => item.field >= 10 && item.field <= 61 && item.wire === 2);
  if (!bodyField) throw new Error('Sidecar envelope has no body.');
  return {
    requestId: fields.string(1) ?? '',
    sessionId: fields.string(2) ?? '',
    epoch: fields.number(3),
    revision: fields.number(4),
    body: decodeBody(bodyField.field, bodyField.value as Uint8Array),
  };
}
