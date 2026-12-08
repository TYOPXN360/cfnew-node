'use strict';

// XHTTP packet-up 的会话与转发思路参考并改编自 eooce/serverless-xhttp
// (MIT, Copyright (c) 2025 eooce)，完整声明见 NOTICE.md。

const net = require('net');
const dgram = require('dgram');
const { parseHeader } = require('./vless');

// XHTTP 只实现 packet-up：上行多个 POST（/path/<session>/<seq>），
// 下行一个长 GET（/path/<session>），与 Xray / v2rayN / Karing / Shadowrocket 兼容。
const MAX_POST_BYTES = 1024 * 1024;
const MAX_PENDING_POSTS = 64;
const MAX_PENDING_BYTES = 4 * 1024 * 1024;
const MAX_SESSIONS = 128;
const MAX_SESSION_ID = 96;
const MAX_HEADER_BYTES = 8192;
const MAX_DOWN_BUFFER = 2 * 1024 * 1024;
const IDLE_MS = Math.max(30_000, Number(process.env.XHTTP_IDLE_MS) || 5 * 60 * 1000);

function normalizeXhttpPath(value) {
  let p = String(value || '').trim().replace(/^\/+|\/+$/g, '');
  p = p.replace(/[^A-Za-z0-9._~-]+/g, '-').replace(/^-+|-+$/g, '');
  return p || 'xhttp';
}

function createXhttpHandler({ uuidBytes, path }) {
  const base = `/${normalizeXhttpPath(path)}`;
  const sessions = new Map();

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const s of sessions.values()) {
      if (now - s.lastActivity >= IDLE_MS) s.close();
    }
  }, 30_000);
  if (sweep.unref) sweep.unref();

  class Session {
    constructor(id) {
      this.id = id;
      this.nextSeq = 0;
      this.pending = new Map();
      this.pendingBytes = 0;
      this.headerBuf = null;
      this.vless = null;
      this.remote = null;
      this.udp = null;
      this.udpPending = null;
      this.downstream = null;
      this.downstreamEnded = false;
      this.headerSent = false;
      this.downBuf = [];
      this.downBytes = 0;
      this.blocked = false;
      this.closed = false;
      this.lastActivity = Date.now();
      this.timer = setTimeout(() => this.close(), IDLE_MS);
      if (this.timer.unref) this.timer.unref();
      sessions.set(id, this);
    }

    touch() {
      this.lastActivity = Date.now();
      if (this.timer && this.timer.refresh) this.timer.refresh();
    }

    attach(res) {
      if (this.closed) {
        res.writeHead(410);
        res.end();
        return;
      }
      if (this.downstream && this.downstream !== res) {
        const old = this.downstream;
        this.downstream = null;
        try { old.end(); } catch {}
      }
      this.downstream = res;
      this.downstreamEnded = false;
      this.blocked = false;
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'cache-control': 'no-store, no-cache, must-revalidate, max-age=0',
        'x-accel-buffering': 'no',
        'access-control-allow-origin': '*',
      });
      if (res.flushHeaders) res.flushHeaders();
      res.on('close', () => { if (this.downstream === res) this.close(); });
      res.on('error', () => { if (this.downstream === res) this.close(); });
      this.touch();
      if (this.vless) {
        this.writeHeader();
        this.flushDown();
      }
    }

    writeHeader() {
      if (!this.downstream || this.headerSent || !this.vless) return;
      if (this.downstream.destroyed) { this.close(); return; }
      this.headerSent = true;
      this.downstream.write(Buffer.from([this.vless.version, 0]));
    }

    sendDown(data) {
      if (this.closed || !data || !data.length) return;
      this.touch();
      if (!this.downstream || this.blocked) {
        this.downBuf.push(data);
        this.downBytes += data.length;
        if (this.downBytes > MAX_DOWN_BUFFER) this.close();
        return;
      }
      if (this.downstream.destroyed) { this.close(); return; }
      this.writeHeader();
      const ok = this.downstream.write(data);
      if (!ok) {
        this.blocked = true;
        this.downstream.once('drain', () => {
          this.blocked = false;
          this.flushDown();
        });
      }
    }

    flushDown() {
      if (this.closed || !this.downstream || this.downstream.destroyed) return;
      this.writeHeader();
      while (!this.blocked && this.downBuf.length) {
        const chunk = this.downBuf.shift();
        this.downBytes -= chunk.length;
        const ok = this.downstream.write(chunk);
        if (!ok) {
          this.blocked = true;
          this.downstream.once('drain', () => {
            this.blocked = false;
            this.flushDown();
          });
          break;
        }
      }
    }

    async push(seq, data) {
      this.touch();
      if (this.closed) throw new Error('session closed');
      if (seq < this.nextSeq) return;
      if (this.pending.has(seq)) return;
      if (this.pending.size >= MAX_PENDING_POSTS || this.pendingBytes + data.length > MAX_PENDING_BYTES) {
        throw new Error('too many pending posts');
      }
      this.pending.set(seq, data);
      this.pendingBytes += data.length;

      while (this.pending.has(this.nextSeq)) {
        const chunk = this.pending.get(this.nextSeq);
        this.pending.delete(this.nextSeq);
        this.pendingBytes -= chunk.length;
        await this.consume(chunk);
        this.nextSeq++;
      }
    }

    async consume(data) {
      if (!this.vless) {
        this.headerBuf = this.headerBuf ? Buffer.concat([this.headerBuf, data]) : data;
        if (this.headerBuf.length > MAX_HEADER_BYTES) throw new Error('vless header too large');
        const h = parseHeader(this.headerBuf, uuidBytes);
        if (h.needMore) return;
        if (h.error) throw new Error(`bad vless header: ${h.error}`);
        if (h.cmd !== 1 && h.cmd !== 2) throw new Error(`unsupported command: ${h.cmd}`);
        if (h.cmd === 2 && h.port !== 53) throw new Error('udp only allows port 53');
        this.headerBuf = null;
        await this.connect(h);
        this.writeHeader();
        this.flushDown();
        if (h.rest.length) await this.write(h.rest);
        return;
      }
      await this.write(data);
    }

    async connect(h) {
      if (h.cmd === 1) {
        const remote = await new Promise((resolve, reject) => {
          const s = net.connect({ host: h.host, port: h.port });
          const timer = setTimeout(() => {
            s.destroy();
            reject(new Error('connect timeout'));
          }, 10_000);
          s.once('connect', () => {
            clearTimeout(timer);
            resolve(s);
          });
          s.once('error', (err) => {
            clearTimeout(timer);
            reject(err);
          });
        });
        this.remote = remote;
        remote.setNoDelay(true);
        remote.on('data', (d) => this.sendDown(d));
        remote.on('end', () => { this.endDown(); this.close(); });
        remote.on('error', () => this.close());
        remote.on('close', () => this.close());
      } else {
        const udp = dgram.createSocket(net.isIPv6(h.host) ? 'udp6' : 'udp4');
        this.udp = udp;
        udp.on('message', (msg) => {
          const len = Buffer.alloc(2);
          len.writeUInt16BE(msg.length);
          this.sendDown(Buffer.concat([len, msg]));
        });
        udp.on('error', () => this.close());
        await new Promise((resolve, reject) => {
          udp.bind(0, () => resolve());
          udp.once('error', reject);
        });
      }
      this.vless = h;
      this.touch();
    }

    async write(data) {
      if (this.closed) throw new Error('session closed');
      this.touch();
      if (this.udp) {
        this.writeUdp(data);
        return;
      }
      const remote = this.remote;
      if (!remote || remote.destroyed) throw new Error('remote closed');
      await new Promise((resolve, reject) => {
        remote.write(data, (err) => (err ? reject(err) : resolve()));
      });
    }

    writeUdp(data) {
      this.udpPending = this.udpPending ? Buffer.concat([this.udpPending, data]) : data;
      while (this.udpPending.length >= 2) {
        const len = this.udpPending.readUInt16BE(0);
        if (this.udpPending.length < len + 2) break;
        const pkt = this.udpPending.subarray(2, 2 + len);
        this.udpPending = this.udpPending.subarray(2 + len);
        if (len) {
          this.udp.send(pkt, this.vless.port, this.vless.host, (err) => {
            if (err) this.close();
          });
        }
      }
      if (this.udpPending.length > 65537) this.close();
    }

    endDown() {
      if (!this.downstream || this.downstreamEnded) return;
      this.downstreamEnded = true;
      try { this.downstream.end(); } catch {}
    }

    close() {
      if (this.closed) return;
      this.closed = true;
      clearTimeout(this.timer);
      sessions.delete(this.id);
      this.pending.clear();
      this.downBuf = [];
      if (this.remote) {
        this.remote.removeAllListeners();
        this.remote.destroy();
        this.remote = null;
      }
      if (this.udp) {
        try { this.udp.close(); } catch {}
        this.udp = null;
      }
      this.endDown();
    }
  }

  function makeRoom() {
    if (sessions.size < MAX_SESSIONS) return true;
    let oldest = null;
    for (const s of sessions.values()) {
      if (!oldest || s.lastActivity < oldest.lastActivity) oldest = s;
    }
    if (!oldest) return false;
    oldest.close();
    return true;
  }

  function getSession(id) {
    let s = sessions.get(id);
    if (!s) {
      if (!makeRoom()) return null;
      s = new Session(id);
    }
    return s;
  }

  function onGet(req, res, id) {
    const s = getSession(id);
    if (!s) {
      res.writeHead(503, { 'content-type': 'text/plain' });
      res.end('too many sessions');
      return;
    }
    s.attach(res);
  }

  function onPost(req, res, id, seq) {
    const s = getSession(id);
    if (!s) {
      res.writeHead(503, { 'content-type': 'text/plain' });
      res.end('too many sessions');
      return;
    }

    let size = 0;
    let done = false;
    const chunks = [];
    const finish = (code, body) => {
      if (done) return;
      done = true;
      if (!res.headersSent) {
        res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      }
      res.end(body);
    };

    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_POST_BYTES) {
        finish(413, 'post too large');
        req.destroy();
        s.close();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (done) return;
      done = true;
      const body = Buffer.concat(chunks);
      s.push(seq, body)
        .then(() => {
          if (res.headersSent) {
            if (!res.writableEnded) res.end();
            return;
          }
          res.writeHead(200, {
            'content-type': 'text/plain; charset=utf-8',
            'cache-control': 'no-store',
            'access-control-allow-origin': '*',
          });
          res.end('ok');
        })
        .catch(() => {
          s.close();
          if (!res.headersSent) {
            res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
            res.end('bad gateway');
          } else if (!res.writableEnded) {
            res.end();
          }
        });
    });

    req.on('aborted', () => {
      done = true;
      s.close();
    });
    req.on('error', () => {
      done = true;
      s.close();
    });
  }

  function handle(req, res, url) {
    if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return false;

    const parts = url.pathname.slice(base.length).split('/').filter(Boolean);
    if (parts.length < 1 || parts.length > 2) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return true;
    }

    const id = parts[0];
    if (!id || id.length > MAX_SESSION_ID || !/^[A-Za-z0-9._~=+-]+$/.test(id)) {
      res.writeHead(400, { 'content-type': 'text/plain' });
      res.end('bad session');
      return true;
    }

    let seq = null;
    if (parts.length === 2) {
      if (!/^\d+$/.test(parts[1])) {
        res.writeHead(400, { 'content-type': 'text/plain' });
        res.end('bad seq');
        return true;
      }
      seq = Number(parts[1]);
      if (!Number.isSafeInteger(seq) || seq > 1_000_000_000) {
        res.writeHead(400, { 'content-type': 'text/plain' });
        res.end('bad seq');
        return true;
      }
    }

    if (req.method === 'GET' && seq === null) {
      onGet(req, res, id);
      return true;
    }
    if (req.method === 'POST' && seq !== null) {
      onPost(req, res, id, seq);
      return true;
    }

    res.writeHead(405, { allow: 'GET, POST', 'content-type': 'text/plain' });
    res.end('method not allowed');
    return true;
  }

  return {
    base,
    handle,
    close() {
      clearInterval(sweep);
      for (const s of [...sessions.values()]) s.close();
    },
  };
}

module.exports = { createXhttpHandler, normalizeXhttpPath };
