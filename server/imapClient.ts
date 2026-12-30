import net from 'node:net';
import tls from 'node:tls';

export interface ImapConfigStored {
  enabled: boolean;
  host: string;
  port: number;
  tls: boolean;
  username: string;
  password: string; // Stored server-side only; NEVER returned in API responses
  folder: string;
  webhook_secret: string; // Stored server-side only; NEVER returned in API responses
  last_test_status: 'untested' | 'connected' | 'not_connected';
  last_test_message: string | null;
  last_tested_at: string | null;
  updated_at: string | null;
}

export interface ImapTestResult {
  connected: boolean;
  status: 'connected' | 'not_connected';
  message: string;
  capabilities: string[];
  tested_at: string;
}

function escapeImapString(val: string): string {
  return '"' + val.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function isValidImapHost(host: string): boolean {
  const clean = host.trim();
  if (!clean || clean.length > 255) return false;
  if (/[\s\r\n\0\/\\@]/.test(clean)) return false;
  return /^[a-zA-Z0-9._:-]+$/.test(clean);
}

class SimpleImapSocket {
  private socket: net.Socket | tls.TLSSocket;
  private buffer = '';
  private closed = false;

  constructor(socket: net.Socket | tls.TLSSocket) {
    this.socket = socket;
    this.socket.setEncoding('utf8');
    this.socket.on('close', () => {
      this.closed = true;
    });
  }

  readUntil(predicate: (acc: string) => boolean, timeoutMs = 4500): Promise<string> {
    if (predicate(this.buffer)) {
      const out = this.buffer;
      this.buffer = '';
      return Promise.resolve(out);
    }

    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        this.socket.off('data', onData);
        this.socket.off('error', onErr);
        this.socket.off('close', onClose);
      };
      const onData = (chunk: string) => {
        this.buffer += chunk;
        if (predicate(this.buffer)) {
          const out = this.buffer;
          this.buffer = '';
          cleanup();
          resolve(out);
        }
      };
      const onErr = (err: Error) => {
        cleanup();
        reject(err);
      };
      const onClose = () => {
        cleanup();
        if (predicate(this.buffer)) {
          const out = this.buffer;
          this.buffer = '';
          resolve(out);
        } else {
          reject(new Error('IMAP socket closed before completing handshake.'));
        }
      };

      timer = setTimeout(() => {
        cleanup();
        reject(new Error(`IMAP connection timed out after ${timeoutMs}ms.`));
      }, timeoutMs);

      this.socket.on('data', onData);
      this.socket.on('error', onErr);
      this.socket.on('close', onClose);
    });
  }

  async sendCommand(tag: string, cmd: string, timeoutMs = 4500): Promise<string> {
    if (this.closed) {
      throw new Error('IMAP socket is already closed.');
    }
    this.socket.write(`${tag} ${cmd}\r\n`);
    const tagRegex = new RegExp(`(^|\\r?\\n)${tag} (OK|NO|BAD)[^\\r\\n]*\\r?\\n?`, 'i');
    return this.readUntil((acc) => tagRegex.test(acc), timeoutMs);
  }

  destroy(): void {
    try {
      this.socket.destroy();
    } catch {
      // ignore
    }
  }
}

function connectSocket(host: string, port: number, useTls: boolean, timeoutMs = 4500): Promise<net.Socket | tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        sock.destroy();
        reject(new Error(`Connection timed out connecting to ${host}:${port}.`));
      }
    }, timeoutMs);

    const onConnect = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(sock);
    };

    const sock = useTls
      ? tls.connect({ host, port, servername: host, rejectUnauthorized: true }, onConnect)
      : net.createConnection({ host, port }, onConnect);

    sock.once('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
  });
}

/**
 * Performs a real TCP/TLS IMAP handshake (greeting + CAPABILITY + optional LOGIN).
 * Honestly reports `Not connected` when unconfigured, unreachable, or rejected.
 */
export async function testImapConnection(config: ImapConfigStored): Promise<ImapTestResult> {
  const testedAt = new Date().toISOString();

  if (!config.host || !config.host.trim()) {
    return {
      connected: false,
      status: 'not_connected',
      message: 'Not connected: IMAP server host is empty.',
      capabilities: [],
      tested_at: testedAt,
    };
  }
  if (!isValidImapHost(config.host)) {
    return {
      connected: false,
      status: 'not_connected',
      message: 'Not connected: IMAP server host contains invalid characters.',
      capabilities: [],
      tested_at: testedAt,
    };
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    return {
      connected: false,
      status: 'not_connected',
      message: 'Not connected: IMAP port must be between 1 and 65535.',
      capabilities: [],
      tested_at: testedAt,
    };
  }

  let client: SimpleImapSocket | null = null;
  try {
    const rawSocket = await connectSocket(config.host.trim(), config.port, config.tls, 4500);
    client = new SimpleImapSocket(rawSocket);

    const greeting = await client.readUntil((acc) => /^\* (OK|PREAUTH|BYE)[^\r\n]*\r?\n/im.test(acc), 4500);
    if (/^\* BYE/im.test(greeting)) {
      return {
        connected: false,
        status: 'not_connected',
        message: 'Not connected: IMAP server immediately closed session (BYE).',
        capabilities: [],
        tested_at: testedAt,
      };
    }

    const capResp = await client.sendCommand('A001', 'CAPABILITY', 4500);
    const capMatch = /\* CAPABILITY ([^\r\n]+)/i.exec(capResp);
    const capabilities = capMatch ? capMatch[1].trim().split(/\s+/) : [];

    if (config.username.trim() && config.password) {
      const loginResp = await client.sendCommand(
        'A002',
        `LOGIN ${escapeImapString(config.username.trim())} ${escapeImapString(config.password)}`,
        4500
      );
      if (!/(^|\r?\n)A002 OK/i.test(loginResp)) {
        const reasonLine = loginResp.split(/\r?\n/).find((l) => /A002 (NO|BAD)/i.test(l)) ?? 'Authentication rejected.';
        await client.sendCommand('A003', 'LOGOUT', 1500).catch(() => {});
        return {
          connected: false,
          status: 'not_connected',
          message: `Not connected: ${reasonLine.replace(/^A002 (NO|BAD)\s*/i, '')}`,
          capabilities,
          tested_at: testedAt,
        };
      }
    } else if (config.username.trim() && !config.password) {
      await client.sendCommand('A002', 'LOGOUT', 1500).catch(() => {});
      return {
        connected: false,
        status: 'not_connected',
        message: 'Not connected: IMAP username is set, but password is missing (handshake succeeded; credentials required to log in).',
        capabilities,
        tested_at: testedAt,
      };
    }

    await client.sendCommand('A009', 'LOGOUT', 1500).catch(() => {});
    return {
      connected: true,
      status: 'connected',
      message: config.username.trim()
        ? `Connected & authenticated to ${config.host}:${config.port} (${config.tls ? 'TLS' : 'Plain'})`
        : `Connected to ${config.host}:${config.port} (${config.tls ? 'TLS' : 'Plain'})`,
      capabilities,
      tested_at: testedAt,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      connected: false,
      status: 'not_connected',
      message: `Not connected: ${msg}`,
      capabilities: [],
      tested_at: testedAt,
    };
  } finally {
    client?.destroy();
  }
}

/**
 * Fetches unseen raw RFC-822 messages from the configured IMAP folder when reachable & authenticated.
 */
export async function fetchUnseenImapMessages(
  config: ImapConfigStored,
  limit = 10
): Promise<Buffer[]> {
  if (!config.host.trim() || !config.username.trim() || !config.password) {
    throw new Error('IMAP host, username, and password must be configured before polling inbox.');
  }

  const rawSocket = await connectSocket(config.host.trim(), config.port, config.tls, 6000);
  const client = new SimpleImapSocket(rawSocket);

  try {
    await client.readUntil((acc) => /^\* (OK|PREAUTH)[^\r\n]*\r?\n/im.test(acc), 5000);
    const loginResp = await client.sendCommand(
      'I001',
      `LOGIN ${escapeImapString(config.username.trim())} ${escapeImapString(config.password)}`,
      5000
    );
    if (!/(^|\r?\n)I001 OK/i.test(loginResp)) {
      throw new Error('IMAP authentication failed.');
    }

    const folder = config.folder.trim() || 'INBOX';
    const selResp = await client.sendCommand('I002', `SELECT ${escapeImapString(folder)}`, 5000);
    if (!/(^|\r?\n)I002 OK/i.test(selResp)) {
      throw new Error(`Could not open IMAP folder "${folder}".`);
    }

    const searchResp = await client.sendCommand('I003', 'SEARCH UNSEEN', 5000);
    const searchMatch = /\* SEARCH([^\r\n]*)/i.exec(searchResp);
    const ids = (searchMatch?.[1] ?? '')
      .trim()
      .split(/\s+/)
      .filter((x) => /^\d+$/.test(x))
      .slice(0, limit);

    const messages: Buffer[] = [];
    for (let i = 0; i < ids.length; i++) {
      const msgId = ids[i];
      const tag = `F${String(i + 1).padStart(3, '0')}`;
      const fetchResp = await client.sendCommand(tag, `FETCH ${msgId} (RFC822)`, 8000);
      const literalMatch = /\{(\d+)\}\r?\n([\s\S]*)/i.exec(fetchResp);
      if (literalMatch) {
        const expectedLen = Number(literalMatch[1]);
        const rawSlice = literalMatch[2].slice(0, expectedLen);
        messages.push(Buffer.from(rawSlice, 'latin1'));
      }
    }

    await client.sendCommand('I999', 'LOGOUT', 2000).catch(() => {});
    return messages;
  } finally {
    client.destroy();
  }
}
