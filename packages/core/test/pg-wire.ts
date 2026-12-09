/**
 * TEST-ONLY minimal PostgreSQL client (wire protocol v3, trust auth only).
 * Lets the test suite run against a real Postgres without installing `pg`.
 * Every value comes back as text, which also checks that the adapter copes
 * with drivers that do not convert types.
 */
import { connect, type Socket } from "node:net";

export type Row = Record<string, unknown>;
export interface QueryResult { rows: Row[]; rowCount: number | null }

class PgError extends Error {
  code: string;
  constructor(fields: Record<string, string>) {
    super(fields.M ?? "PostgreSQL error");
    this.code = fields.C ?? "";
  }
}

function cstr(value: string): Buffer {
  return Buffer.concat([Buffer.from(value, "utf8"), Buffer.from([0])]);
}

function message(type: string, body: Buffer): Buffer {
  const header = Buffer.alloc(5);
  header.write(type, 0, "ascii");
  header.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([header, body]);
}

function int16(n: number) { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; }
function int32(n: number) { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; }

function serialize(value: unknown): Buffer | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Buffer.from(value.toISOString());
  if (typeof value === "boolean") return Buffer.from(value ? "true" : "false");
  return Buffer.from(String(value));
}

export class WireClient {
  private socket!: Socket;
  private buffer = Buffer.alloc(0);
  private waiters: ((msg: { type: string; body: Buffer }) => void)[] = [];
  private queue: { type: string; body: Buffer }[] = [];
  private chain: Promise<unknown> = Promise.resolve();

  static async open(options: { host: string; port: number; user: string; database: string }) {
    const client = new WireClient();
    await client.start(options);
    return client;
  }

  private async start(options: { host: string; port: number; user: string; database: string }) {
    this.socket = connect({ host: options.host, port: options.port });
    await new Promise<void>((resolve, reject) => {
      this.socket.once("connect", resolve);
      this.socket.once("error", reject);
    });

    this.socket.on("data", (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      while (this.buffer.length >= 5) {
        const length = this.buffer.readInt32BE(1);
        if (this.buffer.length < length + 1) break;
        const msg = { type: String.fromCharCode(this.buffer[0]!), body: this.buffer.subarray(5, length + 1) };
        this.buffer = this.buffer.subarray(length + 1);
        const waiter = this.waiters.shift();
        if (waiter) waiter(msg); else this.queue.push(msg);
      }
    });

    const params = Buffer.concat([
      cstr("user"), cstr(options.user), cstr("database"), cstr(options.database), Buffer.from([0]),
    ]);
    this.socket.write(Buffer.concat([int32(params.length + 8), int32(196608), params]));

    for (;;) {
      const msg = await this.next();
      if (msg.type === "R" && msg.body.readInt32BE(0) !== 0) throw new Error("Only trust auth is supported");
      if (msg.type === "E") throw new PgError(this.fields(msg.body));
      if (msg.type === "Z") return;
    }
  }

  private next(): Promise<{ type: string; body: Buffer }> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  private fields(body: Buffer): Record<string, string> {
    const out: Record<string, string> = {};
    let i = 0;
    while (i < body.length && body[i] !== 0) {
      const key = String.fromCharCode(body[i]!);
      const end = body.indexOf(0, i + 1);
      out[key] = body.toString("utf8", i + 1, end);
      i = end + 1;
    }
    return out;
  }

  query(text: string, params?: unknown[]): Promise<QueryResult> {
    const run = this.chain.then(() => this.run(text, params));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async run(text: string, params?: unknown[]): Promise<QueryResult> {
    if (!params || params.length === 0) {
      this.socket.write(message("Q", cstr(text)));
    } else {
      const values = params.map(serialize);
      const bind = Buffer.concat([
        cstr(""), cstr(""), int16(0), int16(values.length),
        ...values.flatMap((v) => (v === null ? [int32(-1)] : [int32(v.length), v])),
        int16(0),
      ]);
      this.socket.write(Buffer.concat([
        message("P", Buffer.concat([cstr(""), cstr(text), int16(0)])),
        message("B", bind),
        message("D", Buffer.concat([Buffer.from("P"), cstr("")])),
        message("E", Buffer.concat([cstr(""), int32(0)])),
        message("S", Buffer.alloc(0)),
      ]));
    }

    let columns: string[] = [];
    const rows: Row[] = [];
    let rowCount: number | null = null;
    let error: PgError | null = null;

    for (;;) {
      const msg = await this.next();
      if (msg.type === "T") {
        const count = msg.body.readInt16BE(0);
        columns = [];
        let i = 2;
        for (let c = 0; c < count; c += 1) {
          const end = msg.body.indexOf(0, i);
          columns.push(msg.body.toString("utf8", i, end));
          i = end + 1 + 18;
        }
      } else if (msg.type === "D") {
        const count = msg.body.readInt16BE(0);
        const row: Row = {};
        let i = 2;
        for (let c = 0; c < count; c += 1) {
          const len = msg.body.readInt32BE(i);
          i += 4;
          if (len === -1) row[columns[c]!] = null;
          else { row[columns[c]!] = msg.body.toString("utf8", i, i + len); i += len; }
        }
        rows.push(row);
      } else if (msg.type === "C") {
        const tag = msg.body.toString("utf8", 0, msg.body.length - 1);
        const last = Number(tag.split(" ").pop());
        rowCount = Number.isFinite(last) ? last : null;
      } else if (msg.type === "E") {
        error = new PgError(this.fields(msg.body));
      } else if (msg.type === "Z") {
        if (error) throw error;
        return { rows, rowCount };
      }
    }
  }

  close() {
    this.socket.write(message("X", Buffer.alloc(0)));
    this.socket.end();
  }
}

/** A tiny pool: enough for transactions and real parallel connections. */
export function wirePool(options: { host: string; port: number; user: string; database: string }) {
  const idle: WireClient[] = [];
  const all: WireClient[] = [];

  async function acquire() {
    const client = idle.pop() ?? (await WireClient.open(options));
    if (!all.includes(client)) all.push(client);
    return client;
  }

  return {
    async query(text: string, params?: unknown[]) {
      const client = await acquire();
      try { return await client.query(text, params); } finally { idle.push(client); }
    },
    async connect() {
      const client = await acquire();
      return {
        query: (text: string, params?: unknown[]) => client.query(text, params),
        release: () => { idle.push(client); },
      };
    },
    end() { for (const c of all) c.close(); },
  };
}
